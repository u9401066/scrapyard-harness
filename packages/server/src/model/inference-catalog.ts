// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";

// An agent may execute tools before the HTTP client gets a response.
export class InferenceBoundaryError extends Error {
  constructor(
    message: string,
    readonly phase: "before-send" | "after-send" = "before-send",
  ) {
    super(message);
  }
}

// A rejected POST may already have been accepted upstream. Preserve ambiguity
// without exposing the native transport error, and never replay automatically.
export class InferenceDeliveryError extends Error {
  readonly phase = "unconfirmed";
  constructor() {
    super("Unconfirmed model request delivery");
  }
}

const delegated = [
  "x-router-agent",
  "x-router-tools",
  "x-router-pool",
  "x-router-loaded",
  "x-router-select-ms",
];

export async function checkInferenceResponse(
  response: Response,
  phase: "before-send" | "after-send",
) {
  const redirected = response.redirected || (response.status >= 300 && response.status < 400);
  if (!redirected && !delegated.some((key) => response.headers.has(key))) return;
  const denied = new InferenceBoundaryError(
    redirected ? "Blocked redirected model response" : "Blocked delegated model response",
    phase,
  );
  try {
    await response.body?.cancel();
  } catch {
    // Even an errored stream must surface the same non-replayable boundary.
    throw denied;
  }
  throw denied;
}

// The catalog never receives conversation data, tool headers or client metadata.
// Callers supply the same pinned socket transport for both requests.
export async function requestCatalog(
  list: URL,
  model: string,
  init: RequestInit,
  send: typeof fetch,
  route: "native" | "router-chat",
) {
  const timeout = AbortSignal.timeout(5000);
  const authorization = new Headers(init.headers).get("authorization");
  try {
    await assertModelCatalog(
      await send(list.href, {
        method: "GET",
        headers: authorization ? { authorization } : {},
        redirect: "error",
        signal: init.signal ? AbortSignal.any([init.signal, timeout]) : timeout,
      }),
      model,
      route,
    );
  } catch (error) {
    if (error instanceof InferenceBoundaryError) throw error;
    throw new InferenceBoundaryError("Check adapter model list");
  }
}

export function validInferenceModel(id: string) {
  return id.trim().length > 0 && id.trim().toLowerCase() !== "agent";
}

const catalog = z.object({
  data: z.array(
    z.object({
      id: z.string().min(1),
      owned_by: z.string().nullish(),
      meta: z.unknown().optional(),
      context_length: z.unknown().optional(),
      max_model_len: z.unknown().optional(),
    }),
  ),
});

const windowTokens = z.int().min(1024).max(4_194_304);
const slot = z.object({ n_ctx: windowTokens });
const limits = z.object({ context_length: windowTokens, max_model_len: windowTokens });

export async function assertModelCatalog(
  response: Response,
  model: string,
  route: "native" | "router-chat" = "native",
) {
  if (route === "native") await checkInferenceResponse(response, "before-send");
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new InferenceBoundaryError("Check adapter model list");
  }
  const pieces: Uint8Array[] = [];
  let size = 0;
  for await (const part of response.body) {
    size += part.byteLength;
    if (size > 256 * 1024) throw new InferenceBoundaryError("Check adapter model list size");
    pieces.push(part);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.concat(pieces).toString("utf8"));
  } catch {
    throw new InferenceBoundaryError("Check adapter model list");
  }
  const result = catalog.safeParse(parsed);
  if (!result.success) throw new InferenceBoundaryError("Check adapter model list");
  const { data } = result.data;
  const isRouter = (entry: (typeof data)[number]) =>
    entry.owned_by?.trim().toLowerCase() === "llama-mcp-router";
  const virtual = (entry: (typeof data)[number]) =>
    !validInferenceModel(entry.id) || isRouter(entry);
  const matches = data.filter((m) => m.id === model);
  if (
    matches.length !== 1 ||
    matches.some(virtual) ||
    new Set(data.map((row) => row.id)).size !== data.length
  )
    throw new InferenceBoundaryError("Expected exactly one approved model");
  if (route === "native" ? data.some(virtual) : !data.some(isRouter))
    throw new InferenceBoundaryError(
      "Check adapter route against the advertised inference service",
    );
  // A standalone context_length may be a training limit. Require the server
  // limit too and never use the pair to enlarge a smaller active slot.
  const window = slot.safeParse(matches[0]?.meta);
  const pair = limits.safeParse(matches[0]);
  if (!pair.success) return window.success ? window.data.n_ctx : undefined;
  const reported = Math.min(pair.data.context_length, pair.data.max_model_len);
  return window.success ? Math.min(reported, window.data.n_ctx) : reported;
}
