// SPDX-License-Identifier: Apache-2.0
import "./synthetic-directory.js";
import { randomUUID } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { AgentDefinitionRegistry } from "../src/agents/definitions.js";
import { OpenAICompatiblePlanningModel } from "../src/model/openai.js";
import { OpenAICompatibleAgentModel } from "../src/model/openai-agent.js";
import { fetchCompletion, retryAfterMs } from "../src/model/retry-after.js";
import { createPlan } from "./helpers.js";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});
function chat(signal?: AbortSignal) {
  return fetchCompletion("https://127.0.0.1/v1/chat/completions", {
    method: "POST",
    body: JSON.stringify({ model: "demo" }),
    ...(signal ? { signal } : {}),
  });
}
function limited(delay = "7") {
  return new Response("busy", { status: 429, headers: { "retry-after": delay } });
}
const invoke = (signal?: AbortSignal) =>
  new OpenAICompatibleAgentModel("https://127.0.0.1/v1", "demo", "unused", 60).step(
    new AgentDefinitionRegistry().forRole("coder"),
    {
      sessionId: randomUUID(),
      agentRunId: randomUUID(),
      objective: "test",
      systemPrompt: "",
      observations: [],
      artifacts: {},
    },
    [],
    signal,
  );
it("[model.backoff] respects provider timing for chat, plan and act without replaying tools or retrying 401", async () => {
  vi.useFakeTimers();
  const fetcher = vi.spyOn(globalThis, "fetch");
  for (const route of ["chat", "plan", "act"]) {
    const times: number[] = [];
    fetcher.mockImplementation(async () => {
      times.push(Date.now());
      if (times.length === 1) return limited();
      const content = JSON.stringify(
        route === "plan" ? createPlan() : { content: "ok", artifact: null },
      );
      return Response.json({ choices: [{ message: { role: "assistant", content } }] });
    });
    const request =
      route === "chat"
        ? chat()
        : route === "plan"
          ? new OpenAICompatiblePlanningModel(
              "https://127.0.0.1",
              "demo",
              "unused",
              60,
            ).generatePlan("test", "")
          : invoke();
    await vi.advanceTimersByTimeAsync(6999);
    expect(times).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    await request;
    expect(times).toHaveLength(2);
    expect(times[1]! - times[0]!).toBe(7000);
  }
  fetcher
    .mockReset()
    .mockImplementation(
      async () => new Response("", { status: 401, headers: { "retry-after": "1" } }),
    );
  expect((await chat()).status).toBe(401);
  await expect(invoke()).rejects.toThrow(/401/);
  expect(fetcher).toHaveBeenCalledTimes(2);
});
it("[model.wait] honors HTTP dates, total wait bounds, abort and a maximum of three attempts", async () => {
  vi.useFakeTimers();
  const now = Date.UTC(2026, 1, 1);
  expect(retryAfterMs(limited(new Date(now + 3000).toUTCString()), now)).toBe(3000);
  expect(retryAfterMs(limited("-1"), now)).toBeUndefined();
  const fetcher = vi.spyOn(globalThis, "fetch").mockImplementation(async () => limited("120"));
  expect((await chat()).status).toBe(429);
  await expect(invoke()).rejects.toThrow(/429/);
  expect(fetcher).toHaveBeenCalledTimes(2);
  fetcher.mockReset().mockImplementation(async () => limited());
  const controller = new AbortController();
  const aborted = expect(invoke(controller.signal)).rejects.toThrow(/aborted/);
  const cancelled = expect(chat(controller.signal)).rejects.toThrow();
  await vi.advanceTimersByTimeAsync(100);
  controller.abort();
  await Promise.all([aborted, cancelled]);
  await vi.advanceTimersByTimeAsync(7000);
  expect(fetcher).toHaveBeenCalledTimes(2);
  fetcher.mockClear();
  const result = chat();
  await vi.advanceTimersByTimeAsync(14000);
  expect((await result).status).toBe(429);
  expect(fetcher).toHaveBeenCalledTimes(3);
});

it("[model.delay] keeps huge provider delays finite without retrying early or accepting non-decimal seconds", async () => {
  for (const value of ["", "0x10", "1e2", "1.5", "-2", "+1", "Mon, 32 Dec 2024 00:00:00 GMT"])
    expect(retryAfterMs(limited(value)), value).toBeUndefined();
  const enormous = "1".repeat(400);
  for (const value of [enormous, "9007199254741"]) {
    const delay = retryAfterMs(limited(value));
    expect(Number.isSafeInteger(delay)).toBe(true);
    expect(delay).toBeGreaterThan(30000);
  }
  expect(retryAfterMs(limited("0007"))).toBe(7000);
  expect(retryAfterMs(limited("0".repeat(24) + "7"))).toBe(7000);
  expect(retryAfterMs(limited("0"))).toBe(0);
  const request = vi.spyOn(globalThis, "fetch").mockImplementation(async () => limited(enormous));
  expect((await chat()).status).toBe(429);
  await expect(invoke()).rejects.toThrow("429");
  expect(request).toHaveBeenCalledTimes(2);
});
