import path from "node:path";

const SENSITIVE_NAMES = new Set([".env", ".npmrc", ".pypirc", "credentials.json"]);
const SENSITIVE_DIRECTORIES = new Set([".git", ".ssh", ".aws", ".gnupg"]);

async function main(): Promise<void> {
  let decoded: unknown;
  try {
    decoded = JSON.parse(await readStdin());
  } catch (error) {
    throw new Error(`invalid hook payload: ${errorMessage(error)}`);
  }

  async function readStdin(): Promise<string> {
    const chunks: string[] = [];
    for await (const chunk of process.stdin) {
      chunks.push(String(chunk));
    }
    return chunks.join("");
  }
  if (
    !decoded ||
    typeof decoded !== "object" ||
    !("patch" in decoded) ||
    typeof decoded.patch !== "string"
  ) {
    throw new Error("hook payload must contain a string patch");
  }
  const unsafe = [...patchPaths(decoded.patch)].filter(isUnsafe).sort();
  if (unsafe.length > 0) {
    throw new Error(`sensitive or unsafe patch paths: ${unsafe.join(", ")}`);
  }
}

function patchPaths(patch: string): Set<string> {
  const paths = new Set<string>();
  for (const line of patch.split("\n")) {
    if (line.startsWith("--- ") || line.startsWith("+++ ")) {
      const target = line.slice(4).split("\t", 1)[0]?.trim();
      if (target) {
        paths.add(target);
      }
    } else if (line.startsWith("diff --git ")) {
      for (const target of line.slice("diff --git ".length).split(" ").slice(0, 2)) {
        paths.add(target);
      }
    }
  }
  return paths;
}

function isUnsafe(rawPath: string): boolean {
  if (rawPath === "/dev/null" || rawPath === "dev/null") {
    return false;
  }
  const target = rawPath.startsWith("a/") || rawPath.startsWith("b/") ? rawPath.slice(2) : rawPath;
  const normalized = path.posix.normalize(target);
  const parts = normalized.split("/");
  return (
    target.startsWith("/") ||
    target.includes("\\") ||
    !target ||
    normalized === ".." ||
    normalized.startsWith("../") ||
    parts.some((part) => part === "" || part === ".." || SENSITIVE_DIRECTORIES.has(part)) ||
    SENSITIVE_NAMES.has(parts.at(-1) ?? "") ||
    (parts.at(-1) ?? "").startsWith(".env.")
  );
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

void main().catch((error: unknown) => {
  process.stderr.write(`${errorMessage(error)}\n`);
  process.exitCode = 1;
});
