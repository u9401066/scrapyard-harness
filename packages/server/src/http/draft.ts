// SPDX-License-Identifier: Apache-2.0
import {
  saveDraftRequestSchema,
  sessionDraftSchema,
  sessionParamsSchema,
} from "@scrapyard/protocol";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { WorkflowConflictError } from "../errors.js";
import type { Services } from "../services.js";

const path = "/v1/sessions/:sessionId/draft";
const schema = {
  params: sessionParamsSchema,
  querystring: z.strictObject({}),
  response: { 200: sessionDraftSchema },
};
async function noStore(_request: FastifyRequest, reply: FastifyReply) {
  reply.header("cache-control", "private, no-store");
}

export function registerDraftRoutes(instance: FastifyInstance, { store }: Services) {
  const app = instance.withTypeProvider<ZodTypeProvider>();
  const read = store.database.prepare(
    "SELECT version, content_json FROM session_drafts WHERE session_id = ?",
  );
  const create = store.database.prepare(
    `INSERT INTO session_drafts(session_id, version, content_json) VALUES (?, 1, ?)
     ON CONFLICT(session_id) DO NOTHING`,
  );
  const update = store.database.prepare(
    `UPDATE session_drafts SET version = version + 1, content_json = ?
     WHERE session_id = ? AND version = ?`,
  );

  app.get(path, { schema, onRequest: noStore }, ({ params: { sessionId } }) => {
    store.getConversation(sessionId);
    const row = read.get(sessionId);
    return sessionDraftSchema.parse({
      sessionId,
      version: row?.version ?? 0,
      content: row ? JSON.parse(String(row.content_json)) : "",
    });
  });
  app.post(
    path,
    { schema: { ...schema, body: saveDraftRequestSchema }, onRequest: noStore },
    ({ params: { sessionId }, body: { version, content } }) => {
      store.getConversation(sessionId);
      // Keep unsent text out of events and catalogs. JSON preserves embedded
      // NULs when round-tripping SQLite TEXT through the Node SQLite driver.
      const encoded = JSON.stringify(content);
      const written =
        version === 0 ? create.run(sessionId, encoded) : update.run(encoded, sessionId, version);
      if (!written.changes) throw new WorkflowConflictError("Draft changed. Reload before saving.");
      return { sessionId, version: version + 1, content };
    },
  );
}
