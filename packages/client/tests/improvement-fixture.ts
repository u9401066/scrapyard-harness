// SPDX-License-Identifier: Apache-2.0
// One set of synthetic worker files and expected public data for Server, Web and IDE.
import type { ImprovementProgress, ImprovementRun } from "@scrapyard/protocol";

export function improvementFixture(now: number) {
  const cases: Pick<
    ImprovementRun,
    "lane" | "behavior" | "behaviorResult" | "review" | "integration" | "reason"
  >[] = [
    { lane: "glimmer", behavior: false, behaviorResult: "not-run" },
    { lane: "ds1214", behavior: true, behaviorResult: "failed", reason: "behavior" },
    {
      lane: "inkling",
      behavior: true,
      behaviorResult: "passed",
      review: "pending",
      integration: "not-integrated",
    },
    {
      lane: "glimmer",
      behavior: true,
      behaviorResult: "passed",
      review: "rejected",
      integration: "not-integrated",
      reason: "scope",
    },
    {
      lane: "inkling",
      behavior: true,
      behaviorResult: "passed",
      review: "approved",
      integration: "integrated",
    },
    { behavior: true },
  ];
  const runs: ImprovementRun[] = cases.map((entry, index) => ({
    ...entry,
    started: now - 10000 * (index + 1),
    ended: now - 10000 * index - 1000,
    kind: "draft",
    area: "editing",
    stage: "grade",
    status: "draft",
    task: "DONE",
    requests: 2,
    tokens: 1100,
    cache: 20,
    ms: 6900,
    toolErrors: 0,
    truncated: 0,
    roles: ["coder", "verifier"],
    tools: ["coder.apply_patch", "verifier.git.diff"],
    syntax: true,
    boundary: true,
  }));
  const progress: ImprovementProgress = {
    state: "daily-cap",
    checked: now,
    total: runs.length,
    proposals: 0,
    controls: 0,
    directions: [],
    lanes: [
      {
        lane: "glimmer",
        state: "daily-cap",
        checked: now,
        remaining: 0,
        earliest: now + 60_000,
        lastSuccess: now - 120_000,
        health: "healthy",
      },
      { lane: "inkling", state: "paused", checked: now, remaining: 4, health: "unknown" },
      { lane: "ds1214", state: "queued", checked: now, remaining: 35, health: "healthy" },
    ],
    runs,
  };
  const status = {
    state: progress.state,
    checked: now,
    total: progress.total,
    proposalCount: 0,
    controlRuns: 0,
    directions: [],
    lanes: progress.lanes!.map((item) => ({ ...item, endpoint: "private-material" })),
  };
  const receipts = runs.map(({ task, syntax, boundary, behavior, behaviorResult, ...row }) => ({
    ...row,
    taskStatus: task,
    grade: {
      syntax,
      pinnedBoundary: boundary,
      onlyNamedBody: boundary,
      behaviorTested: behavior,
      behaviorResult,
      log: "private-material",
    },
    notes: "private-material",
  }));
  return { progress, status, receipts };
}
