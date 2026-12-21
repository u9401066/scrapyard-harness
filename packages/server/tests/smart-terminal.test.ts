import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PolicyViolationError } from "../src/errors.js";
import { createApp } from "../src/http/app.js";
import { WebAccess } from "../src/http/web-access.js";
import { createServices } from "../src/services.js";
import { FakePlanningModel, fixtureWorkspace } from "./helpers.js";

describe("Smart Terminal plugin", () => {
  let fixture: Awaited<ReturnType<typeof fixtureWorkspace>>;

  beforeEach(async () => {
    fixture = await fixtureWorkspace();
  });

  afterEach(async () => {
    await fixture.cleanup();
  });

  it("executes finite structured argv with folded output and durable logs", async () => {
    const services = createServices(fixture.settings, new FakePlanningModel());
    const session = await services.engine.createSession("demo");
    const runId = services.store.createAgentRun({
      sessionId: session.id,
      role: "coder",
      modelId: "terminal-test",
      worktreePath: services.store.getSession(session.id).worktreePath,
    });
    const scoped = services.pluginBus.scoped({
      sessionId: session.id,
      agentRunId: runId,
      role: "coder",
      groups: ["shell"],
    });
    const turn = {
      sessionId: session.id,
      agentRunId: runId,
      objective: "run test",
      systemPrompt: "test",
      observations: [],
      artifacts: {},
    };
    expect(scoped.list().find((tool) => tool.name === "terminal.exec")?.inputSchema).toMatchObject({
      type: "object",
      properties: expect.objectContaining({ command: expect.any(Object) }),
    });
    await expect(
      scoped.execute(
        {
          id: randomUUID(),
          name: "terminal.exec",
          group: "shell",
          arguments: {
            command: process.execPath,
            args: ["-e", "process.stdout.write('early')"],
          },
        },
        turn,
      ),
    ).rejects.toThrow(/ACT mode/);

    await services.engine.generatePlan(session.id, "Run terminal check");
    await services.engine.resolveApproval(
      session.id,
      true,
      services.engine.store.currentPlanSeq(session.id),
    );
    const result = (await scoped.execute(
      {
        id: randomUUID(),
        name: "terminal.exec",
        group: "shell",
        arguments: {
          command: process.execPath,
          args: [
            "-e",
            "for(let i=0;i<100;i++) console.log('Tests passed '+i+' '+ 'x'.repeat(200))",
          ],
          maxOutputChars: 800,
        },
      },
      turn,
    )) as {
      exitCode: number;
      stdout: string;
      logPath: string;
    };
    expect(result.exitCode).toBe(0);
    expect(result.stdout.length).toBeLessThan(1_000);
    expect(result.stdout).toContain("Tests passed");
    expect(await fs.stat(result.logPath)).toMatchObject({ size: expect.any(Number) });

    await expect(
      scoped.execute(
        {
          id: randomUUID(),
          name: "terminal.exec",
          group: "shell",
          arguments: { command: "rm", args: ["-rf", "."] },
        },
        turn,
      ),
    ).rejects.toBeInstanceOf(PolicyViolationError);
    await expect(
      scoped.execute(
        {
          id: randomUUID(),
          name: "terminal.exec",
          group: "shell",
          arguments: {
            command: "git",
            args: ["commit", "--no-verify", "-m", "bypass"],
          },
        },
        turn,
      ),
    ).rejects.toBeInstanceOf(PolicyViolationError);

    const timedOut = (await scoped.execute(
      {
        id: randomUUID(),
        name: "terminal.exec",
        group: "shell",
        arguments: {
          command: process.execPath,
          args: ["-e", "setInterval(()=>{}, 1000)"],
          timeoutMs: 100,
        },
      },
      turn,
    )) as { timedOut: boolean; durationMs: number };
    expect(timedOut.timedOut).toBe(true);
    expect(timedOut.durationMs).toBeLessThan(2_000);
    services.store.close();
  });

  it("provides wait-for and clean snapshots for a persistent PTY session", async () => {
    const services = createServices(fixture.settings, new FakePlanningModel());
    const session = await services.engine.createSession("demo");
    await services.engine.generatePlan(session.id, "Open a REPL");
    await services.engine.resolveApproval(
      session.id,
      true,
      services.engine.store.currentPlanSeq(session.id),
    );
    const runId = services.store.createAgentRun({
      sessionId: session.id,
      role: "coder",
      modelId: "terminal-test",
      worktreePath: session.worktreePath,
    });
    const scoped = services.pluginBus.scoped({
      sessionId: session.id,
      agentRunId: runId,
      role: "coder",
      groups: ["shell"],
    });
    const turn = {
      sessionId: session.id,
      agentRunId: runId,
      objective: "use PTY",
      systemPrompt: "test",
      observations: [],
      artifacts: {},
    };
    const spawned = (await scoped.execute(
      {
        id: randomUUID(),
        name: "terminal.session",
        group: "shell",
        arguments: {
          action: "spawn",
          command: process.execPath,
          args: [
            "-e",
            "process.stdout.write('ready>');process.stdin.on('data',d=>{const t=d.toString().trim();process.stdout.write('echo:'+t+'\\nready>');if(t==='exit')process.exit(0)})",
          ],
        },
      },
      turn,
    )) as { sessionId: string; snapshot: string };
    expect(spawned.snapshot).toContain("ready>");

    const waited = (await scoped.execute(
      {
        id: randomUUID(),
        name: "terminal.session",
        group: "shell",
        arguments: {
          action: "wait_for",
          sessionId: spawned.sessionId,
          waitForRegex: "ready>",
          timeoutMs: 5_000,
        },
      },
      turn,
    )) as { snapshot: string };
    expect(waited.snapshot).toContain("ready>");

    await scoped.execute(
      {
        id: randomUUID(),
        name: "terminal.session",
        group: "shell",
        arguments: {
          action: "send",
          sessionId: spawned.sessionId,
          input: "hello\n",
        },
      },
      turn,
    );
    const echoed = (await scoped.execute(
      {
        id: randomUUID(),
        name: "terminal.session",
        group: "shell",
        arguments: {
          action: "wait_for",
          sessionId: spawned.sessionId,
          waitForRegex: "echo:hello",
          timeoutMs: 5_000,
        },
      },
      turn,
    )) as { snapshot: string };
    expect(echoed.snapshot).toContain("echo:hello");
    await scoped.execute(
      {
        id: randomUUID(),
        name: "terminal.session",
        group: "shell",
        arguments: { action: "kill", sessionId: spawned.sessionId },
      },
      turn,
    );
    await services.smartTerminal?.close();
    services.store.close();
  });

  it("exposes the same terminal policy through the remote HTTP surface", async () => {
    const app = createApp(fixture.settings, new FakePlanningModel());
    const created = await app.inject({
      method: "POST",
      url: "/v1/sessions",
      payload: { repoId: "demo" },
    });
    const session = created.json<{ id: string }>();
    await app.inject({
      method: "POST",
      url: `/v1/sessions/${session.id}/plan`,
      payload: { objective: "Run a safe command" },
    });
    await app.inject({
      method: "POST",
      url: `/v1/sessions/${session.id}/approval`,
      payload: { approved: true, planSeq: app.services.store.currentPlanSeq(session.id) },
    });
    const result = await app.inject({
      method: "POST",
      url: `/v1/sessions/${session.id}/terminal/exec`,
      payload: {
        command: process.execPath,
        args: ["-e", "console.log('remote-ok')"],
      },
    });
    expect(result.statusCode).toBe(200);
    expect(result.json()).toMatchObject({
      exitCode: 0,
      stdout: expect.stringContaining("remote-ok"),
    });
    const blocked = await app.inject({
      method: "POST",
      url: `/v1/sessions/${session.id}/terminal/exec`,
      payload: { command: "curl", args: ["https://example.com"] },
    });
    expect(blocked.statusCode).toBe(403);
    await app.close();
  });
  it("[orca.inspect] confines a browser to approved, current, active worktree probes", async () => {
    const app = createApp({ ...fixture.settings, apiToken: randomUUID() }, new FakePlanningModel());
    const { store, engine, controls } = app.services;
    try {
      const { token } = new WebAccess(store.database).issueDevice();
      const session = await engine.createSession("demo");
      const id = session.id;
      const post = (payload: object, path = "inspect") =>
        app.inject({
          method: "POST",
          url: `/v1/sessions/${id}/terminal/${path}`,
          payload,
          headers: { authorization: "Bearer " + token },
        });
      await engine.generatePlan(id, "Inspect root entries");
      const planSeq = store.currentPlanSeq(id);
      const probe = { planSeq, probe: "workspace" };
      expect((await post(probe)).statusCode).toBe(409);
      await engine.resolveApproval(id, true, planSeq);
      for (const path of ["exec", "session"])
        expect((await post(probe, path)).statusCode).toBe(401);
      expect((await post({ ...probe, command: "node" })).statusCode).toBe(400);
      expect((await post({ ...probe, planSeq: planSeq + 1 })).statusCode).toBe(409);
      await fs.symlink(fixture.root, session.worktreePath + "/package.json", "dir");
      const result = await post(probe);
      expect(result.statusCode).toBe(200);
      expect(result.json()).toMatchObject({
        ...probe,
        sessionId: id,
        node: process.version,
        workspace: { files: 1, manifests: [] },
      });
      expect(result.body).not.toMatch(/logPath|stdout|hello.txt|stderr/);
      expect((await post({ planSeq, probe: "runtime" })).json()).toMatchObject({
        node: process.version,
      });
      controls.pause(id, "test");
      expect((await post(probe)).statusCode).toBe(409);
      controls.resume(id);
      store.organizeConversation(id, { action: "archive" }, "WEB");
      expect((await post(probe)).statusCode).toBe(409);
    } finally {
      await app.close();
    }
  });
});
