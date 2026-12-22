// SPDX-License-Identifier: Apache-2.0
// Do not forward server settings, proxies, authentication or runtime preload options.
const inherited = [
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "TERM",
  "TZ",
  "TMPDIR",
  "NODE_ENV",
  "CI",
];
export function sanitizedChildEnv(source: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const safe: Record<string, string> = {};
  for (const key of inherited) {
    const value = source[key];
    if (value !== undefined) safe[key] = value;
  }
  return safe;
}
