import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { isSensitiveFile, relativePath } from "./code-search/workspace.js";
import { VisibleInputIndex } from "./context/input-refinement.js";

export type LoadedInstructions = {
  files: string[];
  content: string;
};

export class InstructionLoader {
  load(worktreePath: string, operationPath = "."): LoadedInstructions {
    const root = realpathSync(worktreePath);
    const segments = safeSegments(operationPath);
    const locations = [root];
    let current = root;
    for (const segment of segments) {
      current = path.join(current, segment);
      if (!isContained(root, current)) {
        break;
      }
      locations.push(current);
    }
    const files: string[] = [];
    const sections: string[] = [];
    const visible = new VisibleInputIndex();
    for (const directory of locations) {
      const candidate = path.join(directory, "AGENTS.md");
      const scope = relativePath(root, candidate);
      if (isSensitiveFile(scope.toLowerCase()) || !existsSync(candidate)) {
        continue;
      }
      const resolved = realpathSync(candidate);
      const source = relativePath(root, resolved);
      if (!isContained(root, resolved) || isSensitiveFile(source.toLowerCase())) continue;
      const info = statSync(resolved, { bigint: true });
      if (!info.isFile()) continue;
      const body = readFileSync(resolved, "utf8");
      // A link can reassert an earlier rule after a local override. Keep
      // that position and scope. Separate files may intentionally agree.
      const identity = info.ino === 0n ? source : `inode:${info.dev}:${info.ino}`;
      const prior = visible.first(identity, body, `${sections.length + 1} (${source})`);
      files.push(source);
      sections.push(
        prior === undefined
          ? `# ${source}\n\n${body}`
          : `# ${scope}\n\nReapply instructions from section ${prior} here.`,
      );
    }
    return {
      files,
      content: sections.join("\n\n---\n\n"),
    };
  }
}

function safeSegments(operationPath: string): string[] {
  if (operationPath.includes("\\") || path.posix.isAbsolute(operationPath)) {
    return [];
  }
  const normalized = path.posix.normalize(operationPath);
  if (normalized === "." || normalized === ".." || normalized.startsWith("../")) {
    return [];
  }
  return normalized.split("/").filter((segment) => segment && segment !== "..");
}

function isContained(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}
