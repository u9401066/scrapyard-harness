// SPDX-License-Identifier: Apache-2.0
import { type ObserverSnapshot, observerLimit } from "@scrapyard/protocol/observer";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import type { Services } from "../services.js";
import { taskCenter } from "./task-center.js";
import type { WebAccess } from "./web-access.js";

export function registerObserverRoutes(
  instance: FastifyInstance,
  services: Services,
  access: WebAccess,
  bearerOf: (header: string | undefined) => string | undefined,
) {
  const app = instance.withTypeProvider<ZodTypeProvider>();
  app.post("/v1/observer/pair", async (_req, reply) =>
    reply.header("cache-control", "no-store").send(access.start("observer")),
  );
  app.post(
    "/v1/observer/redeem",
    { schema: { body: z.object({ proof: z.string().regex(/^[A-Za-z0-9_-]{43}$/) }).strict() } },
    async (req, reply) => {
      const result = access.redeem(req.body.proof, "observer");
      return reply
        .header("cache-control", "no-store")
        .code(result.state === "approved" ? 200 : result.state === "pending" ? 202 : 410)
        .send(result);
    },
  );
  app.get("/v1/observer/tasks", async (req, reply) => {
    if (!access.isObserver(bearerOf(req.headers.authorization)))
      return reply.code(401).send({ error: "unauthorized" });
    const available = taskCenter(services).tasks.filter((t) => !t.archived);
    // Project fields explicitly. Titles and steps can contain the user's original prompt.
    const snapshot: ObserverSnapshot = {
      tasks: available
        .slice(0, observerLimit)
        .map(({ id, repoId, state, decisions, done, total, updatedAt }) => ({
          id,
          repository: repoId.split(/[\\/]/).at(-1)?.slice(0, 128) || "Project",
          state,
          decisions,
          done,
          total,
          updatedAt,
        })),
      remaining: Math.max(0, available.length - observerLimit),
    };
    return reply.header("cache-control", "private, no-store").send(snapshot);
  });
  app.delete("/v1/observer/device", async (req, reply) => {
    const token = bearerOf(req.headers.authorization);
    if (!token || !access.isObserver(token)) return reply.code(401).send({ error: "unauthorized" });
    access.forget(token);
    return reply.code(204).send();
  });
}
