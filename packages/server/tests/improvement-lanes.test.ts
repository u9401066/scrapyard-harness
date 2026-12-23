// SPDX-License-Identifier: Apache-2.0
import assert from "node:assert/strict";
import { expect, it } from "vitest";
import {
  discoveryAllowance,
  discoveryWindow,
  dispatchOrder,
  lanes,
} from "../src/persistence/improvement-lanes.js";

it("[improvement.budget] counts recent attempts across releases without stopping useful work at 36", () => {
  const day = 86400000;
  const t = { kind: "discovery", status: "proposed", started: 1, ended: 2 };
  const scans = Array.from({ length: 60 }, (_, i) => ({ ...t, started: i + 1, ended: i + 2 }));
  const rows = [
    ...scans,
    { ...t, status: "busy" },
    { ...t, status: "running" },
    { ...t, kind: "draft" },
    { ...t, started: day + 5 },
  ];
  expect(discoveryWindow(rows, "glimmer", day)).toEqual({ state: "ready", discoveries24h: 60 });
  expect(discoveryWindow(rows, "glimmer", day + 1).discoveries24h).toBe(59);
  expect(discoveryWindow(rows, "inkling", day).discoveries24h).toBe(0);
  expect(
    discoveryWindow(
      [...rows, ...scans.map((r) => ({ ...r, lane: "ds1214" as const }))],
      "ds1214",
      day,
    ),
  ).toEqual({ state: "ready", discoveries24h: 60 });
  expect(discoveryWindow(scans, "glimmer", 65, 2).state).toBe("ready");
  expect(discoveryWindow(scans, "glimmer", 65, 3)).toEqual({
    state: "review-backlog",
    earliest: 1800061,
    discoveries24h: 60,
  });
  expect(discoveryWindow(scans, "glimmer", 65, 6).earliest).toBe(3600061);
  expect(discoveryWindow(scans, "glimmer", 3600061, 6).state).toBe("ready");
  expect(discoveryWindow(scans, "glimmer", 65, 0).state).toBe("ready");
  expect(discoveryWindow(scans, "inkling", 65, 6).state).toBe("ready");
  expect(() => discoveryWindow(scans, "glimmer", 65, -1)).toThrow(/backlog/);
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
    discoveries24h: 3,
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
