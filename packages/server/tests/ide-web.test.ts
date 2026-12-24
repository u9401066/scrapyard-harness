// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from "node:crypto";
import { type RpcSocket, ScrapyardRpcClient } from "@scrapyard/client";
import { expect, it } from "vitest";
import { WebSocket } from "ws";
import { createApp } from "../src/http/app.js";
import { WebAccess } from "../src/http/web-access.js";
import { FakePlanningModel, fixtureWorkspace } from "./helpers.js";

async function workspace() {
  const fx = await fixtureWorkspace();
  const token = randomUUID();
  const app = createApp({ ...fx.settings, apiToken: token }, new FakePlanningModel());
  const access = new WebAccess(app.services.store.database);
  const browser = access.issueDevice().token;
  const observer = access.issueDevice("observer").token;
  const url = await app.listen({ host: "127.0.0.1", port: 0 });
  const endpoint = url.replace("http:", "ws:") + "/v1/ws";
  const { id: sessionId, worktreePath } = await app.services.engine.createSession("demo");
  const nodes: ScrapyardRpcClient[] = [];
  const calls: unknown[] = [];
  for (const language of ["python", "typescript"]) {
    const client = new ScrapyardRpcClient(
      endpoint,
      (url) =>
        new WebSocket(url, {
          headers: { authorization: "Bearer " + token },
        }) as unknown as RpcSocket,
    );
    nodes.push(client);
    await client.connect();
    client.registerMethod("node.ide_query", async (params) => {
      calls.push([language, params]);
      return {
        operation: "getDiagnostics",
        diagnostics: [
          { uri: "file:///private.py", diagnostics: [{ severity: 0, message: "withheld" }] },
        ],
      };
    });
    await client.call("node.register", {
      nodeId: randomUUID(),
      sessionId,
      worktreePath,
      profile: { tools: ["diagnostics", "patch"], languages: [language] },
    });
    await client.call("session.attach", {
      sessionId,
      view: "conversation",
      role: "node",
      ide: "remote",
    });
  }
  const close = async () => {
    for (const node of nodes) node.close();
    await app.close();
    await fx.cleanup();
  };
  return { app, sessionId, worktreePath, calls, browser, observer, access, close };
}
it("[nodes.grant] web may request counts only, with no raw query, sync in PLAN or cross-session dispatch", async () => {
  const { app, sessionId, calls, browser, observer, access, close } = await workspace();
  try {
    const send = (
      payload: Record<string, unknown>,
      path = "check",
      device = browser,
      id = sessionId,
    ) =>
      app.inject({
        url: "/v1/sessions/" + id + "/node/" + path,
        method: "POST",
        headers: { authorization: "Bearer " + device },
        payload,
      });
    const res = await send({ language: "python" });
    expect(res.statusCode).toBe(200);
    expect(res.headers["cache-control"]).toContain("no-store");
    const { key } = res.json();
    expect(res.json()).toEqual({
      key: expect.any(String),
      files: 1,
      errors: 1,
      warnings: 0,
      ms: expect.any(Number),
    });
    expect((await send({ target: key, language: "typescript" })).statusCode).toBe(409);
    const other = await app.services.engine.createSession("demo");
    expect((await send({ target: key }, "check", browser, other.id)).statusCode).toBe(409);
    expect((await send({ target: key }, "sync")).statusCode).toBe(403);
    for (const payload of [
      { uri: "anything" },
      { language: "*" },
      { target: "invalid" },
      { operation: "getDiagnostics" },
    ])
      expect((await send(payload)).statusCode).toBe(400);
    expect((await send({}, "check?uri=anything")).statusCode).toBe(400);
    expect((await send({ operation: "getDiagnostics" }, "ide_query")).statusCode).toBe(401);
    for (const device of [observer, randomUUID()])
      expect((await send({}, "check", device)).statusCode).toBe(401);
    access.forget(browser);
    expect((await send({})).statusCode).toBe(401);
    expect(calls).toEqual([["python", { operation: "getDiagnostics", language: "python" }]]);
  } finally {
    await close();
  }
});
it("[nodes.plugin] scoped lsp.call keeps its language when reaching the VS Code provider", async () => {
  const { app, sessionId, worktreePath, calls, close } = await workspace();
  try {
    const agentRunId = app.services.store.createAgentRun({
      sessionId,
      worktreePath,
      role: "explorer",
      modelId: "local",
    });
    const tools = app.services.pluginBus.scoped({
      sessionId,
      agentRunId,
      role: "explorer",
      groups: ["lsp"],
    });
    for (const language of ["python", "typescript"]) {
      await tools.execute(
        {
          id: randomUUID(),
          name: "lsp.call",
          group: "lsp",
          arguments: { method: "getDiagnostics", parameters: { language } },
        },
        {
          sessionId,
          agentRunId,
          objective: "diagnostics",
          systemPrompt: "test",
          observations: [],
          artifacts: {},
        },
      );
    }
    expect(calls).toEqual(
      ["python", "typescript"].map((language) => [
        language,
        { operation: "getDiagnostics", language },
      ]),
    );
  } finally {
    await close();
  }
});

it("[fleet.scope] sends only same-run workspace diagnostics to VS Code and routes an isolated candidate to its own provider", async () => {
  const { app, sessionId, worktreePath, calls, close } = await workspace();
  try {
    const { lspProviders, store, engine } = app.services;
    const other = await engine.createSession("demo");
    const ide = lspProviders.catalog().find((p) => p.kind === "vscode-node");
    if (!ide) throw Error("No IDE");
    const scope = (tree: string) => ({
      sessionId,
      agentRunId: store.createAgentRun({
        sessionId,
        worktreePath: tree,
        role: "explorer",
        modelId: "test",
      }),
      role: "explorer" as const,
      groups: ["lsp"] as const,
    });
    const local = scope(worktreePath);
    const isolated = scope(other.worktreePath);
    let count = 0;
    lspProviders.register({
      id: "python-standin",
      kind: "stdio",
      operations: ["getDiagnostics"],
      priority: ide.priority + 1,
      languages: ["python"],
      invoke: async (_query, scope) => {
        count++;
        return scope.agentRunId;
      },
    });
    const query = { language: "python" };
    await lspProviders.call("lsp", "getDiagnostics", query, local);
    expect(calls).toHaveLength(1);
    expect(count).toBe(0);
    await expect(lspProviders.call("lsp", "getDiagnostics", query, isolated)).resolves.toBe(
      isolated.agentRunId,
    );
    await expect(
      lspProviders.call("lsp", "getDiagnostics", { ...query, provider: ide.id }, isolated),
    ).rejects.toThrow();
    await expect(
      lspProviders.call(
        "lsp",
        "getDiagnostics",
        { ...query, provider: ide.id },
        { ...local, sessionId: other.id },
      ),
    ).rejects.toThrow();
    expect(calls).toHaveLength(1);
    expect(count).toBe(1);
  } finally {
    await close();
  }
});
