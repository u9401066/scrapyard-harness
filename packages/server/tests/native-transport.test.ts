// SPDX-License-Identifier: Apache-2.0
import { once } from "node:events";
import { createServer } from "node:http";
import { afterEach, expect, it, vi } from "vitest";
import { AgentDefinitionRegistry } from "../src/agents/definitions.js";
import { localFetch, nativeInferenceFetch } from "../src/local-network.js";
import { OpenAICompatibleAgentModel } from "../src/model/openai-agent.js";
import { fetchCompletion } from "../src/model/retry-after.js";
import { bridge } from "./arena/bridge.js";

const model = "synthetic";
const base = "http://127.0.0.1:1/v1";
const post = {
  method: "POST",
  body: JSON.stringify({ model, messages: [{ role: "user", content: "synthetic" }] }),
};
const raw = globalThis.fetch;
afterEach(() => {
  vi.unstubAllGlobals();
});

it("[native.matrix] shares one preflight contract across chat, external workers and ordinary evaluation", async () => {
  for (const role of ["chat", "worker", "arena"] as const) {
    for (const scenario of [
      "agent",
      "duplicate",
      "redirect",
      "changed",
      "header",
      "delegated",
    ] as const) {
      let directories = 0;
      let sent = 0;
      const send: typeof fetch = async (url, init) => {
        expect(init?.redirect).toBe("error");
        if (url === base + "/models") {
          directories++;
          expect(init?.body).toBeUndefined();
          expect(init?.method).toBe("GET");
          if (scenario === "redirect")
            return new Response(null, { status: 307, headers: { location: base } });
          const data = [{ id: model }];
          if (scenario === "agent" || (scenario === "changed" && directories > 1))
            data.push({ id: "agent" });
          if (scenario === "duplicate") data.push({ id: "other" }, { id: "other" });
          return Response.json(
            { data },
            scenario === "header" ? { headers: { "x-router-agent": "yes" } } : {},
          );
        }
        expect(url).toBe(base + (role === "worker" ? "/responses" : "/chat/completions"));
        expect(init?.method).toBe("POST");
        sent++;
        return Response.json(
          { usage: { prompt_tokens: 4, completion_tokens: 2 } },
          scenario === "delegated" ? { headers: { "x-router-tools": "present" } } : {},
        );
      };
      vi.stubGlobal("fetch", send);
      const proxy = role === "arena" ? await bridge(base, model, 641, false) : undefined;
      const run = async () => {
        if (proxy) {
          const result = await raw(proxy.base + "/chat/completions", {
            ...post,
            body: JSON.stringify({ ...JSON.parse(post.body), model: "bench" }),
          });
          await result.text();
          return result.status;
        }
        const result = await (role === "worker"
          ? nativeInferenceFetch(base + "/responses", post, send)
          : fetchCompletion(base + "/chat/completions", post));
        await result.text();
        return result.status;
      };
      try {
        if (scenario === "changed") expect(await run()).toBe(200);
        if (proxy) {
          expect(await run()).toBe(502);
          expect(proxy.usage).toMatchObject({ blocked: true, transport: true });
          expect(await run()).toBe(502);
        } else {
          await expect(run()).rejects.toMatchObject({
            phase: scenario === "delegated" ? "after-send" : "before-send",
          });
        }
        expect(directories).toBe(scenario === "changed" ? 2 : 1);
        expect(sent).toBe(scenario === "changed" || scenario === "delegated" ? 1 : 0);
      } finally {
        await proxy?.close();
        vi.unstubAllGlobals();
      }
    }
  }
});

it("[native.reject] rejects invalid destinations, preflight interruption and router headers without any content", async () => {
  const send = vi.fn<typeof fetch>();
  const url = base + "/chat/completions";
  await expect(nativeInferenceFetch(base + "/models", post, send)).rejects.toThrow("Blocked");
  await expect(
    nativeInferenceFetch("https://outside.invalid/responses", post, send),
  ).rejects.toThrow("Blocked");
  await expect(
    nativeInferenceFetch(url, { ...post, headers: { "X-Router-Bypass": "1" } }, send),
  ).rejects.toThrow("Blocked");
  await expect(
    localFetch(url, { ...post, body: JSON.stringify({ model: "agent" }) }, undefined, send),
  ).rejects.toThrow("Blocked");
  expect(send).not.toHaveBeenCalled();
  const abort = new AbortController();
  send.mockImplementationOnce(async () => {
    abort.abort();
    return Response.json({ data: [{ id: model }] });
  });
  await expect(
    nativeInferenceFetch(url, { ...post, signal: abort.signal }, send),
  ).rejects.toThrow();
  expect(send).toHaveBeenCalledTimes(1);
});

it("[native.delivery] never replays a POST after real redirects, delegation, cancellation errors or unknown delivery", async () => {
  const def = new AgentDefinitionRegistry().forRole("coder");
  const turn = {
    sessionId: "s",
    agentRunId: "r",
    objective: "check",
    systemPrompt: "",
    artifacts: {},
    observations: [],
  };
  for (const mode of ["redirect", "cancel", "lost"] as const) {
    const paths: string[] = [];
    const server = createServer((req, res) => {
      paths.push(req.url ?? "");
      req.resume();
      if (req.url === "/v1/models") {
        res.end(JSON.stringify({ data: [{ id: model }] }));
      } else if (mode === "redirect") {
        res.writeHead(307, { location: "/never" }).end();
      } else {
        res.destroy();
      }
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    try {
      const address = server.address();
      if (!address || typeof address === "string") throw Error("Missing test port");
      const endpoint = `http://127.0.0.1:${address.port}/v1`;
      if (mode === "cancel")
        vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
          if (init.method === "GET") return raw(url, init);
          paths.push(new URL(url).pathname);
          return new Response(
            new ReadableStream({
              cancel() {
                throw Error("fixture cancellation");
              },
            }),
            {
              headers: { "X-Router-Agent": "present" },
            },
          );
        });
      const agent = new OpenAICompatibleAgentModel(endpoint, model, "", 3);
      await expect(agent.step(def, turn, [])).rejects.toThrow(
        mode === "cancel" ? "Blocked delegated" : "Unconfirmed",
      );
      expect(paths).toEqual(["/v1/models", "/v1/chat/completions"]);
    } finally {
      server.closeAllConnections();
      server.close();
      vi.unstubAllGlobals();
    }
  }
});
