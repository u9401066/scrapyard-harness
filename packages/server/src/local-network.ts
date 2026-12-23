// SPDX-License-Identifier: Apache-2.0
import { lookup } from "node:dns";
import { BlockList, isIP } from "node:net";
import { Agent } from "undici";
import {
  assertModelCatalog,
  InferenceBoundaryError,
  validInferenceModel,
} from "./model/inference-catalog.js";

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

// Server processes opt in once, before accepting requests. The standalone
// synthetic router diagnostic runs in a separate process with its own gate.
let requireNative = false;
export function requireNativeInference() {
  requireNative = true;
}

const delegated = [
  "x-router-agent",
  "x-router-tools",
  "x-router-pool",
  "x-router-loaded",
  "x-router-select-ms",
];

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
  const inference = !mcpOrigin && /\/(?:chat\/completions|responses)\/?$/.test(url.pathname);
  if (inference && requireNative) {
    let model: unknown;
    try {
      model = typeof init?.body === "string" ? JSON.parse(init.body)?.model : undefined;
    } catch {
      throw new InferenceBoundaryError("Blocked invalid inference request");
    }
    if (typeof model !== "string" || !validInferenceModel(model))
      throw new InferenceBoundaryError("Blocked invalid inference model");
    const list = new URL(url);
    list.pathname = list.pathname.replace(/\/(?:chat\/completions|responses)\/?$/, "/models");
    const authorization = new Headers(init?.headers).get("authorization");
    const timeout = AbortSignal.timeout(5000);
    const check: RequestInit = {
      method: "GET",
      headers: authorization ? { authorization } : {},
      redirect: "error",
      signal: init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout,
    };
    Object.assign(check, { dispatcher: direct });
    await assertModelCatalog(await send(list.href, check), model);
  }
  const response = await send(input instanceof Request ? input : url.href, options);
  if (inference && delegated.some((key) => response.headers.has(key))) {
    await response.body?.cancel();
    throw new InferenceBoundaryError("Blocked delegated model response");
  }
  return response;
}
