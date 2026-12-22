// SPDX-License-Identifier: Apache-2.0
import { lookup } from "node:dns";
import { BlockList, isIP } from "node:net";
import { Agent } from "undici";

const networks = new BlockList();
networks.addSubnet("10.0.0.0", 8);
networks.addSubnet("172.16.0.0", 12);
networks.addSubnet("192.168.0.0", 16);
networks.addSubnet("fc00::", 7, "ipv6");

function allowed(address: string, loopback: boolean) {
  const family = isIP(address);
  if (address === "::1" || (family === 4 && address.startsWith("127."))) return true;
  return !loopback && !!family && networks.check(address, family === 6 ? "ipv6" : "ipv4");
}

function denied() {
  return new Error("Blocked destination outside the local service boundary");
}

export function localUrl(input: string | URL, scope: "model" | "loopback" = "model") {
  if (!URL.canParse(String(input))) throw denied();
  const url = new URL(input);
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.hash ||
    url.search ||
    (host !== "localhost" &&
      !(scope === "model" && host === "llama-server") &&
      !allowed(host, scope === "loopback"))
  )
    throw denied();
  return url;
}

export function validModelUrl(input: string) {
  try {
    localUrl(input);
    return true;
  } catch {
    return false;
  }
}

// The socket gets only checked answers from this lookup. Never validate one
// DNS response and let a second resolution or an ambient proxy pick the peer.
const direct = new Agent({
  connect: {
    lookup(host, options, done) {
      if (host !== "localhost" && host !== "llama-server") return done(denied(), "", 0);
      lookup(host, { ...options, all: true }, (error, addresses) => {
        if (
          error ||
          !addresses.length ||
          addresses.some((row) => !allowed(row.address, host === "localhost"))
        )
          return done(denied(), "", 0);
        const [first] = addresses;
        if (!first) return done(denied(), "", 0);
        if (options.all) return done(null, addresses);
        done(null, first.address, first.family);
      });
    },
  },
});

export async function localFetch(
  input: string | URL | Request,
  init?: RequestInit,
  mcpOrigin?: string,
  send: typeof fetch = globalThis.fetch,
) {
  const url = localUrl(
    input instanceof Request ? input.url : input,
    mcpOrigin ? "loopback" : "model",
  );
  if (mcpOrigin && url.origin !== mcpOrigin) throw denied();
  const options: RequestInit = { ...init, redirect: "error" };
  // Node uses the dispatcher extension on its built-in Fetch implementation.
  Object.assign(options, { dispatcher: direct });
  return send(input instanceof Request ? input : url.href, options);
}
