// SPDX-License-Identifier: Apache-2.0
import { lookup } from "node:dns";
import { BlockList, isIP } from "node:net";
import { Agent } from "undici";
import {
  checkInferenceResponse,
  InferenceBoundaryError,
  InferenceDeliveryError,
  requestCatalog,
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

const completion = /\/(?:chat\/completions|responses)\/?$/;

function pinned(init?: RequestInit) {
  // Node uses the dispatcher extension on its built-in Fetch implementation.
  const options: RequestInit = { ...init, redirect: "error" };
  Object.assign(options, { dispatcher: direct });
  return options;
}

async function infer(
  url: URL,
  init: RequestInit,
  send: typeof fetch,
  route: "native" | "router-chat",
) {
  if (
    !completion.test(url.pathname) ||
    init.method?.toUpperCase() !== "POST" ||
    typeof init.body !== "string"
  )
    throw new InferenceBoundaryError("Blocked invalid inference request");
  // Snapshot the model, bytes and headers before the asynchronous catalog check.
  const headers = new Headers(init.headers);
  if (route === "native" && [...headers.keys()].some((name) => name.startsWith("x-router-")))
    throw new InferenceBoundaryError("Blocked router header");
  const options = pinned({ ...init, headers });
  let model: unknown;
  try {
    model = JSON.parse(init.body)?.model;
  } catch {
    throw new InferenceBoundaryError("Blocked invalid inference request");
  }
  if (typeof model !== "string" || !validInferenceModel(model))
    throw new InferenceBoundaryError("Blocked invalid inference model");
  const list = new URL(url);
  list.pathname = list.pathname.replace(completion, "/models");
  await requestCatalog(list, model, options, (input, check) => send(input, pinned(check)), route);
  options.signal?.throwIfAborted();
  let response: Response;
  try {
    response = await send(url.href, options);
  } catch (error) {
    if (error instanceof InferenceBoundaryError) throw error;
    throw new InferenceDeliveryError();
  }
  await checkInferenceResponse(response, "after-send");
  return response;
}

// Every model caller, including embedded clients and standalone workers, checks
// the native directory immediately before each POST. No process opt-in or cache.
export async function nativeInferenceFetch(
  input: string | URL,
  init: RequestInit,
  send: typeof fetch = globalThis.fetch,
) {
  return infer(localUrl(input), init, send, "native");
}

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
  if (!mcpOrigin && completion.test(url.pathname))
    return nativeInferenceFetch(url, init ?? {}, send);
  return send(input instanceof Request ? input : url.href, pinned(init));
}

// Only the standalone diagnostic can send this fixed synthetic probe. Do not
// expose a switch that could let application content bypass native inference.
export async function routerChatDiagnostic(base: string, model: string, stream: boolean) {
  const url = localUrl(base);
  if (base !== url.origin + "/v1" || typeof stream !== "boolean" || typeof model !== "string")
    throw denied();
  url.pathname += "/chat/completions";
  return infer(
    url,
    {
      method: "POST",
      headers: { "content-type": "application/json", "X-Router-Bypass": "1" },
      signal: AbortSignal.timeout(35000),
      body: JSON.stringify({
        model,
        messages: [
          {
            role: "user",
            content: "chat: Use the read_file tool to read index.ts now. Do not answer in prose.",
          },
        ],
        max_tokens: 256,
        stream,
        ...(stream ? { stream_options: { include_usage: true } } : {}),
        temperature: 0.15,
        seed: 441,
        chat_template_kwargs: { enable_thinking: false },
        tools: [
          {
            type: "function",
            function: {
              name: "read_file",
              description: "Read a single workspace file.",
              parameters: {
                type: "object",
                properties: { path: { type: "string" } },
                required: ["path"],
              },
            },
          },
        ],
        tool_choice: "auto",
      }),
    },
    globalThis.fetch,
    "router-chat",
  );
}
