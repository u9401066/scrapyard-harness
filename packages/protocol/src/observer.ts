// SPDX-License-Identifier: Apache-2.0
export const observerStates = [
  "WAITING_APPROVAL",
  "BLOCKED",
  "FAILED",
  "HELD",
  "PAUSED",
  "INTERRUPTED",
  "PLANNING",
  "IN_PROGRESS",
  "PENDING",
  "COMPLETED",
  "STEPS_DONE",
  "IDLE",
  "REJECTED",
  "CANCELLED",
] as const;
export type ObserverTask = {
  id: string;
  repository: string;
  state: (typeof observerStates)[number];
  decisions: number;
  done: number;
  total: number;
  updatedAt: number;
};
export type ObserverSnapshot = { tasks: ObserverTask[]; remaining: number };
export type ObserverPair = { code: string; proof: string };
export type ObserverGrant = { token: string; expiresAt: number };
export const observerLimit = 100;
export const observerCode = /^VIEW-[A-F0-9]{10}$/;
export const observerToken = /^sydv_[A-Za-z0-9_-]{43}$/;
