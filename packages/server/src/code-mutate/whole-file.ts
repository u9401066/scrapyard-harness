// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from "node:crypto";
import { readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import type { ToolObservation } from "@scrapyard/kernel";
import { kernelStepSchema } from "@scrapyard/protocol";
import { z } from "zod";
import { isSensitiveFile, resolveWorkspacePath } from "../code-search/workspace.js";
import { createUnifiedPatch } from "./unified-diff.js";

const replacement = z.strictObject({
  filePath: z
    .string()
    .max(240)
    .regex(/^(?:[\w-][\w.-]*\/)*[\w-][\w.-]*$/),
  content: z
    .string()
    .max(6000)
    .refine((s) => s.endsWith("\n") && !/[\0\r]/.test(s)),
});
// Convert model output to a normal kernel request. This adapter never writes.
export async function replacementStep(
  root: string,
  input: unknown,
  observations: readonly ToolObservation[],
) {
  const parsed = replacement.safeParse(input);
  if (!parsed.success) throw new Error("Expected one bounded text replacement");
  const { filePath, content } = parsed.data;
  const read = observations.findLast(
    (o) => o.name === "filesystem.read_file" && o.ok && o.arguments?.path === filePath,
  );
  if (
    isSensitiveFile(filePath.toLowerCase()) ||
    !read ||
    Object.keys(read.arguments ?? {}).length !== 1 ||
    typeof read.output !== "string" ||
    read.output.length > 6000 ||
    !read.output.endsWith("\n") ||
    /[\0\r]/.test(read.output)
  )
    throw new Error("Replacement requires a full, recent read of a small text file");
  const target = await resolveWorkspacePath(root, filePath);
  if (
    target !== path.join(await realpath(root), filePath) ||
    (await stat(target)).size > 24000 ||
    (await readFile(target, "utf8")) !== read.output
  )
    throw new Error("Replacement rejected for changed or linked file");
  const patch = createUnifiedPatch("a/" + filePath, "b/" + filePath, read.output, content);
  if (!patch) throw new Error("Empty replacement");
  return kernelStepSchema.parse({
    type: "tool",
    call: {
      id: randomUUID(),
      name: "apply_patch",
      group: "filesystem",
      arguments: { action: "update", filePath, patch },
    },
  });
}
