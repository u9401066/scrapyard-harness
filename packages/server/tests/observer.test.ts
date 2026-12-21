import { randomUUID } from "node:crypto";
import { afterEach, expect, it } from "vitest";
import { createApp } from "../src/http/app.js";
import { WebAccess } from "../src/http/web-access.js";
import { createPlan, FakeAgentModel, FakePlanningModel, fixtureWorkspace } from "./helpers.js";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanups.splice(0).reverse()) await close();
});

async function setup(locked = true) {
  const fixture = await fixtureWorkspace();
  cleanups.push(fixture.cleanup);
  const app = createApp(
    { ...fixture.settings, ...(locked ? { apiToken: randomUUID() } : {}) },
    new FakePlanningModel(),
    new FakeAgentModel(),
  );
  cleanups.push(() => app.close());
  const pair = async () => {
    const response = await app.inject({ method: "POST", url: "/v1/observer/pair" });
    expect(response.statusCode).toBe(200);
    return response.json<{ code: string; proof: string }>();
  };
  const redeem = (proof: string, scope = "observer") =>
    app.inject({ method: "POST", url: "/v1/" + scope + "/redeem", payload: { proof } });
  return { app, pair, redeem, db: app.services.store.database };
}

it("[observer.pair] binds the role at issuance and consumes a proof once", async () => {
  const { app, db, pair, redeem } = await setup();
  const { code, proof } = await pair();
  expect(code).toMatch(/^VIEW-[A-F0-9]{10}$/);
  expect((await redeem(proof)).statusCode).toBe(202);
  expect(() => WebAccess.approve(db, code)).toThrow();
  WebAccess.approve(db, code, "observer");
  expect(() => WebAccess.approve(db, code, "observer")).toThrow();
  expect((await redeem(proof, "web")).statusCode).toBe(410);
  const result = await redeem(proof);
  expect(result.json().token).toMatch(/^sydv_/);
  expect((await redeem(proof)).statusCode).toBe(410);
  const web = (await app.inject({ method: "POST", url: "/v1/web/pair" })).json();
  expect(() => WebAccess.approve(db, web.code, "observer")).toThrow();
  WebAccess.approve(db, web.code);
  expect((await redeem(web.proof)).statusCode).toBe(410);
  expect((await redeem(web.proof, "web")).json().token).toMatch(/^sydw_/);
});

it("[observer.scope] limits a paired observer to status and self-revocation even on loopback", async () => {
  for (const locked of [true, false]) {
    const { app, db, pair, redeem } = await setup(locked);
    const { code, proof } = await pair();
    WebAccess.approve(db, code, "observer");
    const { token } = (await redeem(proof)).json();
    const headers = { authorization: "Bearer " + token };
    const session = await app.services.engine.createSession("demo");
    await app.services.engine.submitPlan(session.id, createPlan("Private test objective"));
    const url = "/v1/observer/tasks";
    expect((await app.inject({ url })).statusCode).toBe(401);
    const result = await app.inject({ url, headers });
    expect(result.statusCode).toBe(200);
    expect(result.headers["cache-control"]).toContain("no-store");
    expect(result.json()).toEqual({
      tasks: [
        {
          id: session.id,
          repository: "demo",
          state: "WAITING_APPROVAL",
          decisions: 1,
          done: 0,
          total: 1,
          updatedAt: expect.any(Number),
        },
      ],
      remaining: 0,
    });
    const sessionUrl = "/v1/sessions/" + session.id;
    for (const route of [
      "/v1/ws",
      "/v1/sessions",
      "/v1/workspace/tasks",
      "/v1/web/device",
      sessionUrl + "/messages",
      sessionUrl + "/events",
    ]) {
      expect((await app.inject({ url: route, headers })).statusCode).toBe(401);
    }
    for (const route of [
      "/v1/web/device",
      "/v1/sessions",
      sessionUrl + "/approval",
      sessionUrl + "/act",
      sessionUrl + "/tools/apply_patch",
    ]) {
      expect(
        (await app.inject({ method: "POST", url: route, headers, payload: {} })).statusCode,
      ).toBe(401);
    }
    expect(
      (await app.inject({ url: "/v1/observer/device", method: "DELETE", headers })).statusCode,
    ).toBe(204);
    expect((await app.inject({ url, headers })).statusCode).toBe(401);
  }
});

it("[observer.client] pairs an external client with the server, rejects expired grants and keeps session links credential-free", async () => {
  const { ObserverClient, observerConversation, observerOrigin } = await import(
    "@scrapyard/client/observer"
  );
  const { app, db } = await setup();
  const origin = await app.listen({ host: "127.0.0.1", port: 0 });
  const sdk = new ObserverClient(origin);
  const { code, proof } = await sdk.pair();
  expect(await sdk.redeem(proof)).toBeNull();
  WebAccess.approve(db, code, "observer");
  const grant = await sdk.redeem(proof);
  if (!grant) throw new Error("No observer grant");
  const session = await app.services.engine.createSession("demo");
  const tasks = await sdk.tasks(grant.token);
  expect(tasks.tasks[0]?.id).toBe(session.id);
  expect(observerConversation("https://example.test/", session.id)).toBe(
    "https://example.test/workspaces?session=" + session.id,
  );
  for (const bad of [
    "http://example.test",
    "https://user@example.test",
    "https://example.test/?redirect=1",
    "file:///",
    "https://example.test/a",
  ])
    expect(() => observerOrigin(bad)).toThrow();
  expect(() => observerConversation(origin, "not-a-session")).toThrow();
  db.prepare("UPDATE web_devices SET expires_at=0").run();
  await expect(sdk.tasks(grant.token)).rejects.toMatchObject({ status: 401 });
});

it("[observer.ide] allows a trusted IDE to approve a status-only pairing without giving the panel IDE access", async () => {
  const { app, pair, redeem } = await setup(false);
  const { WebSocket } = await import("ws");
  const { ScrapyardRpcClient } = await import("@scrapyard/client");
  const address = await app.listen({ host: "127.0.0.1", port: 0 });
  const client = new ScrapyardRpcClient(
    address.replace(/^http/, "ws") + "/v1/ws",
    (url) => new WebSocket(url) as unknown as import("@scrapyard/client").RpcSocket,
  );
  try {
    await client.connect();
    const { code, proof } = await pair();
    await expect(client.call("web.pair.approve", { code })).rejects.toThrow();
    await expect(client.call("observer.pair.approve", { code })).resolves.toMatchObject({
      approved: true,
    });
    const { token } = (await redeem(proof)).json();
    const ws = new WebSocket(address.replace(/^http/, "ws") + "/v1/ws", {
      headers: { authorization: "Bearer " + token },
    });
    const status = await new Promise<number>((resolve, reject) => {
      ws.once("unexpected-response", (_req, res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      });
      ws.once("open", () => {
        ws.close();
        resolve(101);
      });
      ws.once("error", reject);
    });
    expect(status).toBe(401);
  } finally {
    client.close();
  }
});
