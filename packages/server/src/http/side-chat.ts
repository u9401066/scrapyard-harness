import { randomUUID } from "node:crypto";
import {
  type SideChat,
  type SideChatRequest,
  type SideChatSummary,
  sideChatSchema,
  sideChatSummarySchema,
} from "@scrapyard/protocol";
import { ModelError, WorkflowConflictError } from "../errors.js";
import type { EventStore } from "../store/event-store.js";
import type { OpenAiCompatibilityGateway } from "./openai-gateway.js";

type Message = { role: "user" | "assistant"; content: string };

// Bound history independently so long follow-ups cannot evict the source turn.
function recent(messages: Message[], budget: number) {
  const result: Message[] = [];
  for (const message of messages.reverse()) {
    if (budget <= 0) break;
    const content = message.content.slice(0, budget);
    result.unshift({ role: message.role, content });
    budget -= content.length;
  }
  return result;
}

export class SideChats {
  constructor(private readonly store: EventStore) {}

  list(sessionId?: string): SideChatSummary[] {
    const rows = this.store.database
      .prepare(
        `SELECT session_id AS sessionId, side_id AS sideId,
       substr(question, 1, 80) AS title FROM side_chat_turns WHERE turn = 1
       ${sessionId === undefined ? "" : "AND session_id = ?"} ORDER BY rowid DESC`,
      )
      .all(...(sessionId === undefined ? [] : [sessionId]));
    return sideChatSummarySchema.array().parse(rows);
  }

  get(sessionId: string, sideId: string): SideChat | undefined {
    const rows = this.store.database
      .prepare(
        `SELECT source_seq AS sourceSeq, excerpt, message_id AS messageId, question, answer
       FROM side_chat_turns WHERE session_id = ? AND side_id = ? ORDER BY turn`,
      )
      .all(sessionId, sideId);
    const first = rows[0];
    if (!first) return;
    return sideChatSchema.parse({
      sessionId,
      sideId,
      sourceSeq: first.sourceSeq,
      excerpt: first.excerpt,
      turns: rows,
    });
  }

  async ask(
    request: SideChatRequest,
    model: Pick<OpenAiCompatibilityGateway, "explain" | "modelTimeoutMs">,
  ): Promise<SideChat> {
    const { sessionId, sideId, sourceSeq, excerpt, messageId, content, previousTurns } = request;
    const thread = this.get(sessionId, sideId) ?? {
      sessionId,
      sideId,
      sourceSeq,
      excerpt,
      turns: [],
    };
    if (thread.sourceSeq !== sourceSeq || thread.excerpt !== excerpt)
      throw new WorkflowConflictError("Side chat source cannot change");
    const duplicate = thread.turns.findIndex((t) => t.messageId === messageId);
    if (duplicate >= 0) {
      if (duplicate !== previousTurns || thread.turns[duplicate]?.question !== content)
        throw new WorkflowConflictError("Message ID already used");
      return thread;
    }
    if (thread.turns.length !== previousTurns)
      throw new WorkflowConflictError("Side chat changed. Reopen it to refresh.");

    // Only visible transcript events through the selected turn. This also supports
    // asking about a user turn while its answer is still being produced.
    const { messages } = this.store.sessionMessages(sessionId, sourceSeq + 1);
    const source = messages.at(-1);
    if (
      source?.seq !== sourceSeq ||
      source.payload.failed ||
      (excerpt &&
        (source.payload.role !== "assistant" || !String(source.payload.content).includes(excerpt)))
    )
      throw new WorkflowConflictError("Invalid side chat source");
    const parent: Message[] = [];
    for (const { seq, payload } of messages) {
      if (payload.failed || (payload.role !== "user" && payload.role !== "assistant")) continue;
      // The full selection travels with the question even if the source falls
      // outside the window. Replace only its first occurrence in that event.
      const text = String(payload.content);
      parent.push({
        role: payload.role,
        content:
          seq === sourceSeq && excerpt ? text.replace(excerpt, "[selected passage below]") : text,
      });
    }
    const history = thread.turns.flatMap<Message>((t) => [
      { role: "user", content: t.question },
      { role: "assistant", content: t.answer },
    ]);
    // Reserve only after validating the visible source. Keep the write
    // lock for one statement and leave no prompt data in crash recovery.
    const db = this.store.database;
    const owner = randomUUID();
    const now = Date.now();
    db.prepare("DELETE FROM side_chat_leases WHERE expires_at <= ?").run(now);
    const reserved = db
      .prepare(
        `INSERT INTO side_chat_leases(session_id, side_id, owner, expires_at)
       SELECT ?, ?, ?, ? WHERE NOT EXISTS (
         SELECT 1 FROM side_chat_turns WHERE session_id = ? AND side_id = ? AND turn > ?
       ) ON CONFLICT(session_id, side_id) DO NOTHING`,
      )
      .run(
        sessionId,
        sideId,
        owner,
        now + model.modelTimeoutMs + 15_000,
        sessionId,
        sideId,
        previousTurns,
      );
    if (!reserved.changes)
      throw new WorkflowConflictError(
        "Side chat is already answering or changed. Reopen it to refresh.",
      );
    try {
      const answer = await model
        .explain(sessionId, [
          ...recent(parent, 24000),
          ...recent(history, 20000),
          {
            role: "user",
            content: excerpt
              ? "Selected passage:\n" + excerpt + "\n\nQuestion:\n" + content
              : content,
          },
        ])
        .catch((error: unknown) => {
          throw new ModelError(error instanceof Error ? error.message : "Chat model failed", {
            cause: error,
          });
        });
      if (!answer.trim()) throw new ModelError("Chat model returned no answer");
      // A late response cannot overwrite or release a successor's reservation.
      const saved = db
        .prepare(
          `INSERT INTO side_chat_turns (session_id, side_id, turn, message_id, source_seq, excerpt, question, answer)
         SELECT ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (
           SELECT 1 FROM side_chat_leases WHERE session_id = ? AND side_id = ? AND owner = ? AND expires_at > ?
         )`,
        )
        .run(
          sessionId,
          sideId,
          previousTurns + 1,
          messageId,
          sourceSeq,
          excerpt,
          content,
          answer,
          sessionId,
          sideId,
          owner,
          Date.now(),
        );
      if (!saved.changes)
        throw new WorkflowConflictError("Side chat reservation expired. Reopen it to refresh.");
      return { ...thread, turns: [...thread.turns, { messageId, question: content, answer }] };
    } finally {
      db.prepare(
        "DELETE FROM side_chat_leases WHERE session_id = ? AND side_id = ? AND owner = ?",
      ).run(sessionId, sideId, owner);
    }
  }
}
