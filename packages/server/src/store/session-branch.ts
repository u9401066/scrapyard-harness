// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from "node:crypto";
import type { BranchSessionRequest, EventRecord } from "@scrapyard/protocol";
import { prepareBranchMemory } from "../context/chat-memory.js";
import { WorkflowConflictError } from "../errors.js";
import type { EventStore } from "./event-store.js";

type ChatMessage = {
  role: "user" | "assistant";
  content: string;
  messageId?: string;
};

function visible(
  event: EventRecord | undefined,
  allowFailure = false,
): event is EventRecord & { payload: ChatMessage } {
  const body = event?.payload;
  return (
    !!body &&
    (body.role === "user" || body.role === "assistant") &&
    (body.presentation === undefined || body.presentation === "chat") &&
    (allowFailure || !body.failed) &&
    typeof body.content === "string" &&
    (allowFailure || !!body.content.trim())
  );
}

// Use the same 50-message, reasoning-stripped projection the browser sees.
// A later reply may already exist. Never include events beyond the selected turn.
export function prepareBranch(store: EventStore, id: string, input: BranchSessionRequest) {
  const { sourceSeq, action } = input;
  const page = store.sessionMessages(id, sourceSeq + 1).messages;
  const anchor = page.at(-1);
  if (anchor?.seq !== sourceSeq || !visible(anchor, action === "regenerate"))
    throw new WorkflowConflictError("無法從該訊息建立分支。");

  let draft = "";
  let context = page;
  let boundary = sourceSeq + 1;
  if (action !== "branch") {
    let user: EventRecord | undefined = action === "edit" ? anchor : undefined;
    if (action === "regenerate") {
      const { role, messageId } = anchor.payload;
      if (role !== "assistant" || typeof messageId !== "string" || !messageId)
        throw new WorkflowConflictError("找不到對應的原始提問。");
      user = store
        .findChatTurn(id, messageId)
        .find((event) => event.seq < sourceSeq && event.payload.role === "user" && visible(event));
    }
    if (!visible(user) || user.payload.role !== "user" || user.payload.content.length > 16_000)
      throw new WorkflowConflictError("請選擇有效的原始提問。");
    if (action === "regenerate" && user.payload.attachments)
      throw new WorkflowConflictError("無法自動重送含附件的提問，請編輯原訊息並重新選取檔案。");
    draft = user.payload.content;
    boundary = user.seq;
    context = store.sessionMessages(id, user.seq).messages;
  }

  // Copy only user-visible text. Re-key paired turns inside the destination so
  // future regeneration works without inheriting request IDs from the parent.
  const messages: ChatMessage[] = [];
  const ids = new Map<string, string>();
  let remaining = 64_000;
  let firstCopied = boundary;
  for (const event of context.reverse()) {
    if (!remaining) break;
    if (!visible(event)) continue;
    const { role, content, messageId } = event.payload;
    // Keep older turns complete. Only an oversized anchor itself needs clipping.
    if (content.length > remaining && event.seq !== sourceSeq) break;
    const text = content.slice(0, remaining).replace(/[\uD800-\uDBFF]$/, "");
    if (!text) break;
    const copy: ChatMessage = { role, content: text };
    if (typeof messageId === "string" && messageId && !event.payload.attachments) {
      copy.messageId = ids.get(messageId) ?? randomUUID();
      ids.set(messageId, copy.messageId);
    }
    messages.unshift(copy);
    firstCopied = event.seq;
    remaining -= text.length;
  }
  const memory = prepareBranchMemory(store, id, firstCopied, boundary);
  return { messages, draft, memory };
}
