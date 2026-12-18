// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";

const count = z.number().int().nonnegative();
export const contextMeasureSchema = z.strictObject({
  mode: z.enum(["auto", "manual", "overflow"]),
  beforeTokens: count,
  afterTokens: count,
  windowTokens: count.positive(),
  reserveTokens: count,
  kept: count,
  compacted: count,
  evidence: count,
  unavailable: count,
  createdAt: count,
});
export type ContextMeasure = z.infer<typeof contextMeasureSchema>;
export const contextReportSchema = z.strictObject({
  sessionId: z.string().uuid(),
  totals: z.strictObject({ auto: count, manual: count, overflow: count, repair: count }),
  latest: contextMeasureSchema.optional(),
  skipped: z.enum(["no-gain", "no-history", "no-new-observations"]).optional(),
  pending: z.boolean(),
});
export type ContextReport = z.infer<typeof contextReportSchema>;
