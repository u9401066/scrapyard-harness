#!/usr/bin/env node
import { promises as fs } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { planSpecSchema } from "@scrapyard/protocol";
import { Command } from "commander";
import { AcpAccess } from "./acp/access.js";
import { RepositoryRegistry } from "./backends/repository-registry.js";
import { loadSettings } from "./config.js";
import { WebAccess } from "./http/web-access.js";
import { registerGateway } from "./persistence/gateway-cli.js";
import { createServices, type Services } from "./services.js";

const program = new Command();
program.name("scrapyard").description("Durable control plane for coding-agent sessions");
registerGateway(program);

program
  .command("approve-acp <code>")
  .description(
    "Allow 30 days of chat, optionally with one registered project and separately approved runs",
  )
  .option("--database <path>", "running Harness database")
  .option("--repo <id>", "registered project allowed for #project")
  .option("--root <path>", "running Harness repository root")
  .action(async (code: string, options: { database?: string; repo?: string; root?: string }) => {
    if (options.repo)
      await new RepositoryRegistry(options.root ?? loadSettings().repositoryRoot).resolve(
        options.repo,
      );
    const db = new DatabaseSync(options.database ?? loadSettings().databasePath);
    try {
      new AcpAccess(db).approve(code, options.repo);
      console.log(options.repo ? "Chat and one project approved" : "Chat only approved");
    } finally {
      db.close();
    }
  });

program
  .command("revoke-acp <code>")
  .description("Revoke the matching ACP chat device")
  .option("--database <path>", "running Harness database")
  .action((code: string, options: { database?: string }) => {
    const db = new DatabaseSync(options.database ?? loadSettings().databasePath);
    try {
      new AcpAccess(db).revokeByCode(code);
      console.log("Chat device revoked");
    } finally {
      db.close();
    }
  });

program
  .command("approve-web <code>")
  .description("Approve the matching browser from this trusted host")
  .option("--database <path>", "path to the running Harness SQLite database")
  .action((code: string, options: { database?: string }) => {
    const db = new DatabaseSync(options.database ?? loadSettings().databasePath);
    try {
      WebAccess.approve(db, code);
      console.log("Browser approved");
    } finally {
      db.close();
    }
  });

program
  .command("approve-observer <code>")
  .description("Allow one observer to read task status for 24 hours")
  .option("--database <path>", "path to the running Harness SQLite database")
  .action((code: string, options: { database?: string }) => {
    const db = new DatabaseSync(options.database ?? loadSettings().databasePath);
    try {
      WebAccess.approve(db, code, "observer");
      console.log("Task observer approved for 24 hours");
    } finally {
      db.close();
    }
  });

program
  .command("session-create")
  .argument("<repo-id>", "repository path relative to SCRAPYARD_REPOSITORY_ROOT")
  .option("--chat-id <id>", "external Open WebUI chat id")
  .action(async (repoId: string, options: { chatId?: string }) => {
    await withServices(async ({ engine }) => {
      print(await engine.createSession(repoId, options.chatId));
    });
  });

program
  .command("plan")
  .argument("<session-id>")
  .argument("[objective]")
  .option("--from-json <path>", "read a PlanSpec instead of calling the model")
  .action(
    async (sessionId: string, objective: string | undefined, options: { fromJson?: string }) => {
      await withServices(async ({ engine }) => {
        if (options.fromJson) {
          const plan = planSpecSchema.parse(
            JSON.parse(await fs.readFile(options.fromJson, "utf8")),
          );
          await engine.submitPlan(sessionId, plan);
          print({ plan, planSeq: engine.store.currentPlanSeq(sessionId) });
          return;
        }
        if (!objective) {
          throw new Error("objective is required when --from-json is not used");
        }
        print(await engine.planForReview(sessionId, objective));
      });
    },
  );

program
  .command("approve")
  .argument("<session-id>")
  .requiredOption("--plan-seq <number>", "reviewed plan sequence", Number)
  .option("--reject", "reject the pending Plan")
  .action(async (sessionId: string, options: { reject?: boolean; planSeq: number }) => {
    await withServices(async ({ engine }) => {
      print(await engine.resolveApproval(sessionId, !options.reject, options.planSeq));
    });
  });

program
  .command("apply-patch")
  .argument("<session-id>")
  .argument("<patch-file>")
  .action(async (sessionId: string, patchFile: string) => {
    await withServices(async ({ engine }) => {
      print(await engine.applyPatch(sessionId, await fs.readFile(patchFile, "utf8")));
    });
  });

program
  .command("restore")
  .argument("<session-id>")
  .argument("<checkpoint-sha>")
  .action(async (sessionId: string, checkpointSha: string) => {
    await withServices(async ({ engine }) => {
      print(await engine.restoreCheckpoint(sessionId, checkpointSha));
    });
  });

program
  .command("resume")
  .argument("<session-id>")
  .action(async (sessionId: string) => {
    await withServices(async ({ engine }) => {
      const toolResult = await engine.resume(sessionId);
      print({ state: toolResult ? "resumed" : "idle", toolResult });
    });
  });

program
  .command("events")
  .argument("<session-id>")
  .option("--after <sequence>", "sequence to resume after", Number, 0)
  .action(async (sessionId: string, options: { after: number }) => {
    await withServices(async ({ engine }) => {
      print(engine.listEvents(sessionId, options.after));
    });
  });

await program.parseAsync();

async function withServices(operation: (services: Services) => Promise<void>): Promise<void> {
  const services = createServices(loadSettings());
  try {
    await operation(services);
  } finally {
    services.store.close();
  }
}

function print(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}
