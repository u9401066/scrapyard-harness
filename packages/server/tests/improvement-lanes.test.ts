// SPDX-License-Identifier: Apache-2.0
import assert from "node:assert/strict";
import { it } from "vitest";
import { discoveryWindow, dispatchOrder } from "../src/persistence/improvement-lanes.js";

it("[improvement.budget] rolling discovery windows carry the old model across upgrades", () => {
  const day = 86400000;
  const t = { kind: "discovery", status: "proposed", started: 1, ended: 2 };
  const legacy = Array.from({ length: 36 }, (_, i) => ({ ...t, started: i + 1, ended: i + 2 }));
  const rows = [...legacy, { ...t, status: "busy" }, { ...t, kind: "draft" }];
  assert.deepEqual(discoveryWindow(rows, "glimmer", day), {
    state: "daily-cap",
    remaining: 0,
    earliest: day + 1,
  });
  assert.equal(discoveryWindow(rows, "glimmer", day + 1).remaining, 1);
  assert.equal(discoveryWindow(rows, "inkling", day).remaining, 36);
  const both = [...rows, ...legacy.map((r) => ({ ...r, lane: "inkling" as const }))];
  assert.equal(discoveryWindow(both, "inkling", day).remaining, 0);
  assert.equal(discoveryWindow(both, "glimmer", day).remaining, 0);
});
it("[improvement.rotation] rotate dispatch and keep failed discovery local", () => {
  assert.deepEqual(dispatchOrder("glimmer"), ["inkling", "glimmer"]);
  assert.deepEqual(dispatchOrder("inkling"), ["glimmer", "inkling"]);
  const rows = Array.from({ length: 3 }, (_, i) => ({
    lane: "inkling" as const,
    kind: "discovery",
    status: "invalid",
    started: i + 1,
    ended: i + 2,
  }));
  assert.deepEqual(discoveryWindow(rows, "inkling", 5), {
    state: "discovery-backoff",
    earliest: 3600004,
    remaining: 33,
  });
  assert.equal(discoveryWindow(rows, "glimmer", 5).state, "ready");
  assert.equal(discoveryWindow(rows, "inkling", 3600004).state, "ready");
  assert.equal(
    discoveryWindow(
      rows.map((r) => ({ ...r, status: "skip" })),
      "inkling",
      5,
    ).earliest,
    1800004,
  );
});
