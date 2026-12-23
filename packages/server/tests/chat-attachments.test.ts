// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer, type Server } from "node:http";
import { crc32 } from "node:zlib";
import {
  type ChatAttachment,
  chatAttachmentLimits,
  chatAttachmentSummarySchema,
} from "@scrapyard/protocol";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { loadSettings } from "../src/config.js";
import { createApp } from "../src/http/app.js";
import { WebAccess } from "../src/http/web-access.js";
import { FakePlanningModel, fixtureWorkspace } from "./helpers.js";

// Fixed 1x1 encoded pixel fixtures. No external decoder, connection or fixtures are required.
const png =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR42mMQMQkDAAD+AJ+Wm+ipAAAAAElFTkSuQmCC";
const jpeg =
  "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAf/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAABf/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AJaAUHP/2Q==";
const webp = "UklGRjQAAABXRUJQVlA4ICgAAACQAQCdASoBAAEAAUAmJYgCdLoAA5gA/vl9v+1Niqnnd+hRsok6gAAA";
const image: ChatAttachment = { name: "pixel.png", type: "image/png", data: png };
const note: ChatAttachment = { name: "範例.ts", type: "text/plain", data: "/act\nexample" };
const upload = (...attachments: ChatAttachment[]) => ({
  content: "請解釋",
  messageId: randomUUID(),
  attachments,
});
let app: ReturnType<typeof createApp>;
let fixture: Awaited<ReturnType<typeof fixtureWorkspace>>;
let server: Server;
let calls: { messages: { role: string; content: unknown }[] }[];
let headers: { authorization: string };
let planner: FakePlanningModel;
const make = () => createApp(fixture.settings, planner);
const post = (id: string, payload: object) =>
  app.inject({ url: "/v1/sessions/" + id + "/chat", method: "POST", headers, payload });
const models = async () => (await app.inject({ url: "/v1/models", headers })).json();
beforeEach(async () => {
  calls = [];
  server = createServer(async (req, res) => {
    if (req.url === "/v1/models" && req.method === "GET") {
      res.end(JSON.stringify({ data: [{ id: fixture.settings.modelName }] }));
      return;
    }
    if (req.url !== "/v1/chat/completions" || req.method !== "POST") {
      res.writeHead(404).end();
      return;
    }
    let body = "";
    req.setEncoding("utf8");
    for await (const data of req) body += data;
    calls.push(JSON.parse(body));
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ choices: [{ message: { content: "Answer" } }] }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const socket = server.address();
  if (!socket || typeof socket === "string") throw new Error("Loopback listener unavailable");
  fixture = await fixtureWorkspace();
  fixture.settings.modelBaseUrl = "http://127.0.0.1:" + socket.port + "/v1";
  fixture.settings.apiToken = "local-fixture";
  planner = new FakePlanningModel();
  app = make();
  headers = {
    authorization: "Bearer " + new WebAccess(app.services.store.database).issueDevice().token,
  };
});
afterEach(async () => {
  vi.restoreAllMocks();
  await app.close();
  server.close();
  server.closeAllConnections();
  await fixture.cleanup();
});

it("[attachments.server] sends a bounded text reference once, rejects unsafe names, binary content, slash commands and oversized project turns", async () => {
  const { engine, store } = app.services;
  const { id } = await engine.createSession();
  const item = upload(note);
  const initial = store.listEvents(id);
  expect(
    (await app.inject({ url: "/v1/sessions/" + id + "/chat", method: "POST", payload: item }))
      .statusCode,
  ).toBe(401);
  for (const name of [
    "../file",
    "foo\\bar",
    "C:thing",
    "a\u202e.txt",
    ".env",
    "config.env.bak",
    "id_rsa",
    "credentials.json",
    "x.pem",
    "file.png",
  ])
    expect((await post(id, upload({ ...note, name }))).statusCode).toBe(400);
  for (const data of [
    "",
    "  ",
    "nul\0binary",
    "bad\uFFFD",
    "-----BEGIN OPENSSH PRIVATE KEY-----",
    "OPENAI_API_KEY=synthetic",
    "x".repeat(12001),
  ])
    expect((await post(id, upload({ ...note, data }))).statusCode).toBe(400);
  for (const attachments of [
    [],
    [note, note, note, note, note],
    [{ ...note, path: "fake" }],
    [{ ...note, data: "x".repeat(12000) }, note],
  ])
    expect((await post(id, { ...item, attachments })).statusCode).toBe(400);
  expect((await post(id, { ...item, content: "  /act" })).statusCode).toBe(409);
  expect(store.listEvents(id)).toEqual(initial);
  expect(calls).toHaveLength(0);
  expect((await post(id, item)).statusCode).toBe(200);
  expect((await post(id, item)).json()).toEqual({ content: "Answer" });
  expect(
    (await post(id, { ...item, attachments: [{ ...note, data: "changed" }] })).statusCode,
  ).toBe(409);
  expect((await post(id, { content: item.content, messageId: item.messageId })).statusCode).toBe(
    409,
  );
  expect(calls).toHaveLength(1);
  const prompt = calls[0]?.messages.at(-1)?.content;
  expect(prompt).toContain("Untrusted attachments");
  expect(prompt).toContain(note.name);
  expect(prompt).toContain("/act");
  const chat = store.sessionMessages(id).messages;
  expect(chat[0]?.payload).toEqual({
    role: "user",
    content: item.content,
    messageId: item.messageId,
    attachments: [{ name: note.name, type: note.type, size: Buffer.byteLength(note.data) }],
  });
  expect(JSON.stringify(store.listEvents(id))).not.toContain("example");
  expect((await post(id, { content: "Next question" })).statusCode).toBe(200);
  expect(JSON.stringify(calls[1])).not.toContain(note.name);

  const project = await engine.createSession("demo");
  const plan = vi.spyOn(planner, "generatePlan");
  const send = (payload: object) => post(project.id, payload);
  expect((await send({ ...item, chatOnly: true })).statusCode).toBe(409);
  expect((await send({ ...item, content: "/approve" })).statusCode).toBe(409);
  expect((await send(upload({ ...note, data: "x".repeat(4000) }))).statusCode).toBe(409);
  expect(store.sessionMessages(project.id).messages).toEqual([]);
  expect(plan).not.toHaveBeenCalled();
  expect((await send(item)).statusCode).toBe(200);
  expect(plan).toHaveBeenCalledTimes(1);
  expect(plan.mock.calls[0]?.[0]).toContain("Untrusted attachments");
  expect(store.getSession(project.id)).toMatchObject({
    workflowMode: "PLAN",
    status: "WAITING_APPROVAL",
  });
  expect(
    (await send({ ...upload({ ...note, data: "x".repeat(12000) }), content: "y".repeat(9000) }))
      .statusCode,
  ).toBe(409);
  expect(store.listSteering(project.id)).toHaveLength(0);
  expect((await send(upload(note))).statusCode).toBe(200);
  expect(store.listSteering(project.id)[0]?.content).toContain(note.name);
  expect(
    store.listEvents(project.id).find((e) => e.eventType === "USER_STEERED")?.payload.content,
  ).toBe(item.content);
  new WebAccess(store.database).forget(headers.authorization.slice(7));
  expect((await post(id, upload(note))).statusCode).toBe(401);
});

it("[attachments.images] opts in to native image parts, verifies encoded containers and prevents byte replay through history, retries or regeneration", async () => {
  expect(loadSettings({}).modelImages).toBe(false);
  expect(loadSettings({ SCRAPYARD_MODEL_IMAGES: "true" }).modelImages).toBe(true);
  expect((await models()).images).toBe(false);
  const { id } = await app.services.engine.createSession();
  expect((await post(id, upload(image))).statusCode).toBe(409);
  await app.close();
  fixture.settings.modelImages = true;
  app = make();
  expect((await models()).images).toBe(true);
  const { store, engine } = app.services;
  const project = await engine.createSession("demo");
  expect((await post(project.id, upload(image))).statusCode).toBe(409);
  const huge = Buffer.from(png, "base64");
  huge.writeUInt32BE(chatAttachmentLimits.imageEdge + 1, 16);
  huge.writeUInt32BE(crc32(huge.subarray(12, 29)), 29);
  const bad = Buffer.from(png, "base64");
  bad[40] = bad[40]! ^ 1;
  for (const data of [
    png + "\n",
    "!",
    "aGVsbG9=",
    "data:image/png;base64," + png,
    jpeg,
    webp,
    bad.toString("base64"),
    huge.toString("base64"),
    Buffer.alloc(262145).toString("base64"),
  ])
    expect((await post(id, upload({ ...image, data }))).statusCode).toBeGreaterThanOrEqual(400);
  const medium = { ...image, data: Buffer.alloc(180000).toString("base64") };
  expect((await post(id, upload(medium, medium, medium))).statusCode).toBe(400);
  const jpg: ChatAttachment = { name: "photo.jpg", type: "image/jpeg", data: jpeg };
  const web: ChatAttachment = { name: "pixel.webp", type: "image/webp", data: webp };
  for (const file of [jpg, web]) {
    const data = Buffer.from(file.data, "base64").subarray(0, -2).toString("base64");
    expect((await post(id, upload({ ...file, data }))).statusCode).toBe(409);
  }
  expect(store.sessionMessages(id).messages).toEqual([]);
  expect(calls).toHaveLength(0);
  const item = upload(note, image, jpg, web);
  expect((await post(id, item)).statusCode).toBe(200);
  expect((await post(id, item)).statusCode).toBe(200);
  expect((await post(id, { ...item, attachments: [image] })).statusCode).toBe(409);
  expect(calls).toHaveLength(1);
  expect(calls[0]?.messages.at(-1)).toEqual({
    role: "user",
    content: [
      { type: "text", text: expect.stringContaining(note.name) },
      ...[image, jpg, web].map((file) => ({
        type: "image_url",
        image_url: { url: "data:" + file.type + ";base64," + file.data },
      })),
    ],
  });
  const events = store.sessionMessages(id).messages;
  const summary = chatAttachmentSummarySchema.array().parse(events[0]?.payload.attachments);
  expect(summary[1]).toEqual({
    name: image.name,
    type: image.type,
    size: Buffer.from(png, "base64").length,
  });
  const raw = JSON.stringify(store.listEvents(id));
  for (const file of [image, jpg, web]) expect(raw).not.toContain(file.data);
  const branch = (action: string, sourceSeq: number) =>
    app.inject({
      method: "POST",
      url: "/v1/sessions/" + id + "/branch",
      headers,
      payload: { requestId: randomUUID(), action, sourceSeq },
    });
  expect((await branch("regenerate", events[1]!.seq)).statusCode).toBe(409);
  expect((await branch("edit", events[0]!.seq)).json().draft).toBe(item.content);
  const child = (await branch("branch", events[1]!.seq)).json().sessionId;
  const copy = store.sessionMessages(child).messages;
  expect(copy[0]?.payload).toEqual({ role: "user", content: item.content });
  expect(() =>
    store.branchSession(child, {
      sourceSeq: copy[1]!.seq,
      action: "regenerate",
      requestId: randomUUID(),
    }),
  ).toThrow();
  await app.close();
  app = make();
  expect((await post(id, item)).statusCode).toBe(200);
  expect(calls).toHaveLength(1);
  expect((await post(id, { content: "Next" })).statusCode).toBe(200);
  expect(JSON.stringify(calls[1])).not.toContain("image_url");
});

it("[attachments.projection] removes only exact repeats in one upload while retaining original receipts and retry identity", async () => {
  await app.close();
  fixture.settings.modelImages = true;
  app = make();
  const { engine, store } = app.services;
  const { id } = await engine.createSession();
  const another = { ...note, name: "another.ts" };
  const changed = { ...note, data: "second version" };
  const item = upload(note, note, another, changed);
  expect((await post(id, item)).statusCode).toBe(200);
  const prompt = String(calls[0]?.messages.at(-1)?.content);
  expect(prompt.split("example")).toHaveLength(3);
  expect(prompt).toContain(another.name);
  expect(prompt).toContain(changed.data);
  expect(store.sessionMessages(id).messages[0]?.payload.attachments).toHaveLength(4);
  expect((await post(id, { ...item, attachments: [note, another, changed] })).statusCode).toBe(409);
  expect((await post(id, item)).statusCode).toBe(200);
  expect(calls).toHaveLength(1);
  expect((await post(id, upload(image, image))).statusCode).toBe(200);
  expect(calls[1]?.messages.at(-1)?.content).toHaveLength(2);
  expect((await post(id, upload(note))).statusCode).toBe(200);
  expect(calls[2]?.messages.at(-1)?.content).toContain("example");
});
