import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import path from "node:path";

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
    for (const directory of locations) {
      const candidate = path.join(directory, "AGENTS.md");
      if (!existsSync(candidate)) {
        continue;
      }
      const resolved = realpathSync(candidate);
      if (!isContained(root, resolved) || !statSync(resolved).isFile()) {
        continue;
      }
      files.push(path.relative(root, resolved));
      sections.push(
        `# ${path.relative(root, resolved) || "AGENTS.md"}\n\n${readFileSync(resolved, "utf8")}`,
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
  if (normalized === ".") {
    return [];
  }
  return normalized.split("/").filter((segment) => segment && segment !== "..");
}

function isContained(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}
