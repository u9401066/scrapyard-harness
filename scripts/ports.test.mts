// SPDX-License-Identifier: Apache-2.0
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parse, stringify } from "yaml";
import { clientFlows, ideFlows } from "../apps/chat-ui/scripts/port-coverage.ts";
import {
  checkPorts,
  indexRegressions,
  parseLedger,
  preservePorts,
  selectPortTests,
  verifyProvenance,
} from "./ports.mts";
import SmokeCoverage from "./smoke-coverage.mts";
import { selectChecks } from "./staged.mts";

const read = (path: string) => readFileSync(path, "utf8");
const raw = read("references/upstreams.yaml");
const data = parseLedger(raw);
const files = new Set(execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" }).split("\0"));
const catalog = checkPorts();
function changeWeb(edit: (web: Record<string, unknown>) => void) {
  const fixture = parse(raw);
  edit(fixture.web_client);
  return parseLedger(stringify(fixture));
}

test("every source requires all five records, an exact pin and a complete contract", () => {
  for (const field of [
    "repository",
    "license",
    "source_policy",
    "revision",
    "extraction_scope",
    "current_adaptation",
    "contract",
    "gaps",
    "capabilities",
  ]) {
    assert.throws(
      () =>
        changeWeb((web) => {
          delete web[field];
        }),
      new RegExp(field),
    );
  }
  for (const field of ["input", "output", "roles", "permissions"])
    assert.throws(
      () => parseLedger(raw.replace(new RegExp(field + ": .*"), field + ": '  '")),
      new RegExp(field),
    );
  for (const [key, value] of Object.entries({
    revision: "main",
    current_adaptation: "../outside",
    extraction_scope: [],
    capabilities: {},
    gaps: {},
  }))
    assert.throws(() =>
      changeWeb((web) => {
        web[key] = value;
      }),
    );
  for (const field of ["upstream", "retained", "tests", "difference", "acceptance"])
    assert.throws(
      () => parseLedger(raw.replace(new RegExp(field + ": .*"), field + ": null")),
      new RegExp(field),
    );
});

test("a new reference or dependency cannot enter the ledger without evidence", () => {
  const source = parse(raw);
  for (const group of ["references", "runtime_dependencies"]) {
    const fixture = structuredClone(source);
    fixture[group].push({
      ...structuredClone(fixture[group][0]),
      name: "New adapter",
      capabilities: undefined,
    });
    assert.throws(() => parseLedger(stringify(fixture)), /capabilities/);
  }
  assert.throws(
    () =>
      changeWeb((web) => {
        web.name = data.mobile_ui.name;
      }),
    /Duplicate source/,
  );
});

test("protect source, capability, gap and test identities when both lists are edited", () => {
  const next = structuredClone(data);
  next.references.pop();
  assert.throws(() => preservePorts(data, next), /Removed source/);
  const web = data.web_client;
  const key = Object.keys(web.capabilities)[0]!;
  const smaller = structuredClone(data);
  smaller.web_client.capabilities[key]!.tests.pop();
  assert.throws(() => preservePorts(data, smaller), /regression/);
  delete smaller.web_client.capabilities[key];
  assert.throws(() => preservePorts(data, smaller), /capability/);
  const closed = structuredClone(data);
  const gap = Object.keys(web.gaps)[0]!;
  closed.web_client.gaps[gap]!.closed_by = key;
  preservePorts(data, closed);
  assert.throws(
    () =>
      changeWeb((item) => {
        item.gaps = { [gap]: { ...web.gaps[gap], closed_by: "other.missing" } };
      }),
    /closing/,
  );
  delete closed.web_client.gaps[gap];
  assert.throws(() => preservePorts(data, closed), /Keep the gap/);
});

test("check pinned notices, native license text, adapter paths and installed SDK versions", () => {
  for (const file of [
    data.web_client.notice,
    data.mobile_ui.notice,
    data.mobile_ui.source_map,
    "apps/chat-ui/LICENSE",
  ])
    assert.throws(
      () => verifyProvenance(data, files, (path) => (path === file ? "" : read(path))),
      /notice|license|provenance/,
    );
  const drift = structuredClone(data);
  drift.runtime_dependencies[0]!.version = "0.0.0";
  assert.throws(() => verifyProvenance(drift, files, read), /version drift/);
  const missing = structuredClone(data);
  missing.mobile_ui.current_adaptation = ["apps/missing"];
  assert.throws(() => verifyProvenance(missing, files, read), /Missing implementation/);
});

test("independent renderers must pin the fork revision and tagged license notice", () => {
  const stale = structuredClone(data);
  const renderer = stale.references.find(
    (item) => item.source_policy === "external-renderer-no-source-copy",
  );
  assert.ok(renderer);
  renderer.revision = "0".repeat(40);
  assert.throws(() => verifyProvenance(stale, files, read), /external renderer/);
});

test("Orca mobile imports need a matching file-level source entry in both directions", () => {
  const withNewFile = new Set(files).add("apps/chat-ui/src/lib/orca-mobile/Unmapped.svelte");
  assert.throws(() => verifyProvenance(data, withNewFile, read), /Missing Orca file provenance/);
  const withoutFile = new Set(files);
  withoutFile.delete("apps/chat-ui/src/lib/orca-mobile/BottomDrawer.svelte");
  assert.throws(() => verifyProvenance(data, withoutFile, read), /Stale Orca file provenance/);
});

test("require unique, runnable IDs in the correct runner, including the entire browser registry", () => {
  const file = catalog.cases.get("board.retry")!;
  const replace = (value: string) =>
    indexRegressions(data, files, (path) =>
      path === file ? read(path).replace('it("[board.retry] ', value) : read(path),
    );
  assert.throws(() => replace('it.skip("[board.retry] '), /board.retry/);
  assert.throws(() => replace('it("[unlisted.flow] '), /browser registration/);
  assert.throws(
    () => replace('it("[board.retry] copy",()=>{});\nit("[board.retry] '),
    /Duplicate regression/,
  );
  const invalid = structuredClone(data);
  for (const item of invalid.references)
    for (const cap of Object.values(item.capabilities))
      cap.tests = cap.tests.filter((id) => id !== "board.retry");
  assert.throws(() => indexRegressions(invalid, files, read), /Unmapped browser flows/);
});

test("ordinary adapter changes stay targeted and releases run every ledger regression", () => {
  const plan = (path: string) => {
    const selected = selectChecks([path]);
    const ids = selectPortTests(selected, [path], catalog);
    return { selected, ids };
  };
  const agent = plan("packages/server/src/instructions.ts");
  assert.ok(agent.ids.includes("instructions.boundary"));
  assert.deepEqual(agent.selected.flows, []);
  assert.ok(!agent.ids.includes("toon.handoff"));
  assert.ok(
    plan("apps/chat-ui/src/lib/components/ScrapyardOperations.svelte").selected.flows.includes(
      "board.retry",
    ),
  );
  for (const path of ["references/upstreams.yaml", "releases/v1.2.3.md"]) {
    const { selected, ids } = plan(path);
    assert.deepEqual(selected.flows, clientFlows);
    for (const source of catalog.sources) {
      for (const cap of Object.values(source.capabilities)) {
        for (const id of cap.tests) {
          if (clientFlows.includes(id)) continue;
          assert.ok(selected.tests.includes(catalog.cases.get(id)!), id);
          if (!ideFlows.includes(id)) assert.ok(ids.includes(id), id);
        }
      }
    }
  }
});

test("a selected runtime regression must actually pass even if its name is still present", (t) => {
  const original = process.env.SCRAPYARD_PORT_CASES;
  process.env.SCRAPYARD_PORT_CASES = "instructions.boundary";
  t.after(() => {
    if (original === undefined) delete process.env.SCRAPYARD_PORT_CASES;
    else process.env.SCRAPYARD_PORT_CASES = original;
  });
  assert.throws(
    () => new SmokeCoverage().onTestRunEnd([]),
    /non-passing port regressions: instructions.boundary/,
  );
});
