// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";

// An agent may execute tools before the HTTP client gets a response.
export class InferenceBoundaryError extends Error {}

export function validInferenceModel(id: string) {
  return id.trim().length > 0 && id.trim().toLowerCase() !== "agent";
}

const catalog = z.object({
  data: z.array(
    z.object({
      id: z.string().min(1),
      owned_by: z.string().nullish(),
      meta: z.unknown().optional(),
    }),
  ),
});

export async function assertModelCatalog(
  response: Response,
  model: string,
  route: "native" | "router-chat" = "native",
) {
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
  if (matches.length !== 1 || matches.some(virtual))
    throw new InferenceBoundaryError("Expected exactly one approved model");
  if (route === "native" ? data.some(virtual) : !data.some(isRouter))
    throw new InferenceBoundaryError(
      "Check adapter route against the advertised inference service",
    );
  // n_ctx_train describes the training configuration, not the live slot.
  const window = z.object({ n_ctx: z.int().min(1024).max(4_194_304) }).safeParse(matches[0]?.meta);
  return window.success ? window.data.n_ctx : undefined;
}
