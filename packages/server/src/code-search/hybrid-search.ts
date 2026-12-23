import { promises as fs } from "node:fs";
import { create, insertMultiple, search } from "@orama/orama";
import { hybridExcerpt } from "./excerpt.js";
import { resolveWorkspacePath, trackedSourceFiles } from "./workspace.js";

export type HybridSearchMatch = {
  file: string;
  score: number;
  text: string;
};

export async function searchHybrid(
  worktreePath: string,
  query: string,
  options: { scope?: string; maxResults: number },
): Promise<HybridSearchMatch[]> {
  const files = (await trackedSourceFiles(worktreePath, options.scope)).slice(0, 1_500);
  const documents: { file: string; text: string }[] = [];
  for (const file of files) {
    const fullPath = await resolveWorkspacePath(worktreePath, file);
    const stats = await fs.stat(fullPath).catch(() => null);
    if (!stats || stats.size > 200_000) {
      continue;
    }
    const text = await fs.readFile(fullPath, "utf8").catch(() => "");
    if (text) {
      documents.push({ file, text });
    }
  }
  if (documents.length === 0) {
    return [];
  }
  const database = create({
    schema: {
      file: "string",
      text: "string",
    },
  });
  await insertMultiple(database, documents);
  const result = await search(database, {
    term: query,
    limit: options.maxResults,
    tolerance: 1,
  });
  return result.hits.map((hit) => ({
    file: String(hit.document.file),
    score: hit.score,
    text: hybridExcerpt(String(hit.document.text), query),
  }));
}
