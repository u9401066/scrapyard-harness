// SPDX-License-Identifier: Apache-2.0
export const acpCode = /^CHAT-[A-F0-9]{10}$/;
export const acpToken = /^syda_[A-Za-z0-9_-]{43}$/;
export const acpPaths = {
  pair: "/v1/acp/pair",
  redeem: "/v1/acp/redeem",
  device: "/v1/acp/device",
  socket: "/v1/acp",
} as const;
export const acpFrameLimit = 128 * 1024;
export type AcpGrant = { token: string; expiresAt: number; repoId: string | null };
export type AcpUpdate =
  | {
      sessionUpdate: "agent_message_chunk" | "user_message_chunk";
      content: { type: "text"; text: string };
    }
  | {
      sessionUpdate: "plan";
      entries: {
        content: string;
        priority: "medium";
        status: "pending" | "in_progress" | "completed";
      }[];
    };
export type AcpNotification = {
  jsonrpc: "2.0";
  method: "session/update";
  params: { sessionId: string; update: AcpUpdate };
};
