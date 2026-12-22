// SPDX-License-Identifier: Apache-2.0
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readdir, readFile, realpath } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { createApp } from "../src/http/app.js";
import { offlineCommand } from "../src/terminal/offline.js";
import { pairedWeb } from "./orca-web-host.js";

const files = ["clamp.ts", "clamp.test.mjs", "hello.txt", "scrapyard.manifest.yaml"];
async function snapshot(root: string) {
  assert.equal(await realpath(root), resolve(root));
  const entries = (await readdir(root, { withFileTypes: true })).filter(
    (entry) => entry.name !== ".git",
  );
  if (
    entries.length !== files.length ||
    entries.some((e) => !e.isFile() || !files.includes(e.name))
  )
    throw new Error("Unexpected fixture entries");
  return Promise.all(files.map((name) => readFile(join(root, name), "utf8")));
}
function checks(root: string) {
  const [program, ...args] = offlineCommand(process.execPath, ["--test", "clamp.test.mjs"]);
  const test = spawnSync(program, args, {
    cwd: root,
    encoding: "utf8",
    timeout: 15000,
  });
  if (test.error || test.signal || ![0, 1].includes(test.status ?? -1))
    throw new Error("Verification failed");
  return {
    passed: Number(test.stdout.match(/pass (\d+)/)?.[1]),
    failed: Number(test.stdout.match(/fail (\d+)/)?.[1]),
  };
}

export async function localBrowser(
  app: ReturnType<typeof createApp>,
  source: string,
  repo: string,
) {
  const baseline = await snapshot(repo);
  const initial = checks(repo);
  assert.deepEqual(initial, { passed: 3, failed: 3 });
  console.log(JSON.stringify({ initial }));
  await pairedWeb(app, source, async (pair) => {
    const page = await pair({ width: 1440, height: 900 }, "/");
    const press = (name: string) => page.getByRole("button", { name, exact: true }).first().click();
    await press("新對話");
    await page.waitForURL("**/orca?session=*");
    const id = new URL(page.url()).searchParams.get("session");
    assert.ok(id);
    await press("連結儲存庫");
    await page
      .getByPlaceholder("輸入開發需求或接續指令…")
      .fill(
        "Fix only clamp.ts to implement inclusive numeric clamping to [low,high]. Preserve its signature. Use a single bounded task. Verify with node --test clamp.test.mjs. Do not change tests or any other files.",
      );
    await press("送出");
    await page
      .getByRole("button", { name: "核准計畫", exact: true })
      .first()
      .waitFor({ timeout: 120000 });
    const session = app.services.store.getSession(id);
    assert.ok(
      session.repoId === "demo" &&
        session.workflowMode === "PLAN" &&
        session.plan?.tasks.length === 1,
    );
    assert.ok(JSON.stringify(await snapshot(session.worktreePath)) === JSON.stringify(baseline));
    await press("核准計畫");
    await press("任務看板");
    await page.getByText("執行控制", { exact: true }).first().click();
    const completion = page.waitForResponse(
      (r) => r.url().endsWith("/sessions/" + id + "/act") && r.request().method() === "POST",
      { timeout: 450000 },
    );
    await press("執行任務");
    assert.equal((await completion).status(), 200);
    const after = await snapshot(session.worktreePath);
    const onlyTarget =
      after[0] !== baseline[0] && after.slice(1).every((text, i) => text === baseline[i + 1]);
    const original = (await snapshot(repo)).every((text, i) => text === baseline[i]);
    console.log(JSON.stringify({ onlyTarget, original }));
    assert.ok(onlyTarget && original);
    const final = checks(session.worktreePath);
    console.log(JSON.stringify({ final }));
    assert.deepEqual(final, { passed: 6, failed: 0 });
    await press("程式碼變更");
    await page
      .locator("aside.inspector")
      .getByText(/clamp\(/)
      .filter({ visible: true })
      .first()
      .waitFor();
  });
  console.log("Verified local model worktree, tests and Web diff");
}
