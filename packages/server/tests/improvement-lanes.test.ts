// SPDX-License-Identifier: Apache-2.0
import assert from "node:assert/strict";
import { expect, it } from "vitest";
import {
  discoveryAllowance,
  discoveryWindow,
  dispatchOrder,
  lanes,
} from "../src/persistence/improvement-lanes.js";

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
  assert.equal(discoveryWindow(both, "ds1214", day).remaining, 36);
});
it("[improvement.rotation] rotate dispatch and keep failed discovery local", () => {
  assert.deepEqual(dispatchOrder("glimmer"), ["inkling", "ds1214", "glimmer"]);
  assert.deepEqual(dispatchOrder("inkling"), ["ds1214", "glimmer", "inkling"]);
  assert.deepEqual(dispatchOrder("ds1214"), ["glimmer", "inkling", "ds1214"]);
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
  assert.equal(discoveryWindow(rows, "ds1214", 5).state, "ready");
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
it("[improvement.roster] runs only pinned workers once per cycle and rejects invalid rosters", () => {
  expect(dispatchOrder()).toEqual(lanes);
  const pair = ["glimmer", "inkling"] as const;
  expect(dispatchOrder("glimmer", pair)).toEqual(["inkling", "glimmer"]);
  expect(dispatchOrder("inkling", pair)).toEqual(pair);
  expect(dispatchOrder("ds1214", pair)).toEqual(pair);
  expect(dispatchOrder("ds1214", ["ds1214"])).toEqual(["ds1214"]);
  expect(() => dispatchOrder(undefined, [])).toThrow(/lane/);
  expect(() => dispatchOrder(undefined, ["ds1214", "ds1214"])).toThrow(/lane/);
  expect(() => dispatchOrder(undefined, JSON.parse('["unknown"]'))).toThrow(/lane/);
  expect(() => dispatchOrder(JSON.parse('"unknown"'))).toThrow(/lane/);
});
it("[improvement.allowance] adjusts only the next bounded proposal without growing on a timeout", () => {
  const cut = {
    kind: "discovery",
    lane: "inkling" as const,
    status: "invalid",
    started: 101,
    truncated: 1,
  };
  expect(discoveryAllowance([cut], "inkling", 105, 8192)).toBe(2800);
  expect(discoveryAllowance([cut], "glimmer", 105, 8192)).toBe(1400);
  expect(discoveryAllowance([cut], "ds1214", 105, 8192)).toBe(1400);
  expect(discoveryAllowance([{ ...cut, lane: "ds1214" }], "ds1214", 105, 8192)).toBe(2800);
  const second = { ...cut, started: 102, allowance: 2800 };
  const slow = { ...cut, started: 103, status: "timeout", truncated: 0 };
  expect(discoveryAllowance([second, cut, slow], "inkling", 105, 8192)).toBe(5600);
  expect(discoveryAllowance([cut, second], "inkling", 105, 4096)).toBe(4096);
  expect(
    discoveryAllowance(
      [cut, second, { ...slow, status: "proposed", allowance: 5600 }],
      "inkling",
      105,
      8192,
    ),
  ).toBe(2800);
  expect(discoveryAllowance([cut], "inkling", 86400101, 8192)).toBe(1400);
  expect(discoveryAllowance([cut], "inkling", 105, 1000)).toBe(1000);
  expect(() => discoveryAllowance([cut], "inkling", 105, 0)).toThrow(/ceiling/);
});
