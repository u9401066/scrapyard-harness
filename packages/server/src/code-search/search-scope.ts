// Scopes are worktree-relative. Let each existing search engine handle globstar
// traversal, with the same spelling for literal framework routes such as [id].
export function searchGlobs(scope: string): string[] {
  if (
    !scope ||
    scope.includes("\0") ||
    scope.includes("\\") ||
    /^(?:\/|[a-z]:)/i.test(scope) ||
    scope.split("/").includes("..")
  ) {
    throw new Error("search scope must be a worktree-relative path or glob");
  }
  const path = scope
    .split("/")
    .filter((part) => part && part !== ".")
    .join("/");
  if (!path) return ["**/*"];

  // Git pathspecs don't expand brace lists. Bound expansion before passing
  // literal patterns to Git, ripgrep or fast-glob.
  const extensions = /\.\{([\w-]+(?:,[\w-]+)+)\}$/.exec(path);
  const escapeLiteral = (value: string) => value.replace(/[()[\]{}!]/g, "\\$&");
  if (extensions?.[1]) {
    const values = [...new Set(extensions[1].split(","))];
    if (values.length > 32) throw new Error("search scope allows at most 32 extensions");
    const start = escapeLiteral(path.slice(0, extensions.index));
    return values.map((ext) => `${start}.${ext}`);
  }
  const glob = escapeLiteral(path);
  if (/[*?]/.test(glob)) return [glob];
  if (scope.endsWith("/")) return [`${glob}/**`];
  return [glob, `${glob}/**`];
}
