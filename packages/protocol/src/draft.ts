// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";

export const maxDraftLength = 16_000;
const version = z.number().int().nonnegative();
const content = z.string().max(maxDraftLength);

// Version zero means this conversation has never saved a draft. Clearing
// preserves the next version so a stale device cannot resurrect old text.
export const saveDraftRequestSchema = z.strictObject({
  version: version.max(Number.MAX_SAFE_INTEGER - 1),
  content,
});
export type SaveDraftRequest = z.infer<typeof saveDraftRequestSchema>;

export const sessionDraftSchema = z.strictObject({
  sessionId: z.string().uuid(),
  version,
  content,
});
export type SessionDraft = z.infer<typeof sessionDraftSchema>;
