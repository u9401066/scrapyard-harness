// SPDX-License-Identifier: Apache-2.0
import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import path from "node:path";
import { portableProjectPath, projectLimits } from "@scrapyard/protocol";

// The server only supplies a relative name. Never hand VS Code a mutable filesystem URI.
export async function localSnapshot(root: string, name: string) {
  const denied = () => new Error("只可比對工作區內的一般文字檔，請檢查路徑及大小。");
  if (!portableProjectPath(name) || !path.isAbsolute(root)) throw denied();
  let file = path.resolve(root);
  if ((await realpath(file)) !== file) throw denied();
  for (const part of name.split("/")) {
    file = path.join(file, part);
    if ((await lstat(file)).isSymbolicLink()) throw denied();
  }
  const before = await lstat(file);
  if (!before.isFile() || before.nlink !== 1 || before.size > projectLimits.batch) throw denied();
  const handle = await open(
    file,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
  );
  try {
    const info = await handle.stat();
    if (info.dev !== before.dev || info.ino !== before.ino || (await realpath(file)) !== file)
      throw denied();
    const buffer = Buffer.alloc(projectLimits.batch + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    const bytes = buffer.subarray(0, offset);
    if (offset !== before.size || bytes.includes(0)) throw denied();
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } finally {
    await handle.close();
  }
}
