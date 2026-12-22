// SPDX-License-Identifier: Apache-2.0
// Only stdin/stdout reach the parent. Descendants inherit an empty network
// namespace. Never retry on the host when user namespaces are unavailable.
export function offlineCommand(command: string, args: readonly string[]): [string, ...string[]] {
  if (process.platform !== "linux") throw new Error("Local tools require Linux network namespaces");
  return ["/usr/bin/unshare", "--user", "--map-current-user", "--net", "--", command, ...args];
}
