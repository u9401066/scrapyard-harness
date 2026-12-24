import { PassThrough } from "node:stream";
import {
  affectsTaskRoute,
  affectsWorkspaceControls,
  type EventRecord,
  type IdePresence,
  type WorkspaceDiagnostics,
  type WorkspaceUpdates,
} from "@scrapyard/protocol";
import { ZodError } from "zod";
import { outputReport } from "../context/report.js";
import type { Services } from "../services.js";
import { type EventStore, isTranscriptEvent } from "../store/event-store.js";
import type { DeltaBus } from "./delta-bus.js";
import type { JsonRpcHost } from "./rpc.js";

export function affectsOutput(event: EventRecord) {
  return (
    event.eventType === "CONTEXT_USAGE_PLANNED" ||
    (event.eventType === "MODEL_RESPONSE_REJECTED" &&
      (event.payload.kind === "output-limit" || event.payload.kind === "stream-incomplete"))
  );
}

// Both conversation transports use the same numeric projection. Never forward a
// raw rejection payload or fetch the rest of the context report on every step.
export function outputUpdate(store: EventStore, sessionId: string) {
  try {
    const output = outputReport(store, sessionId);
    return output.plan || output.latestRejection ? { output } : {};
  } catch (error) {
    // Report invalid historical data to the client without exposing payloads
    // or letting a schema error break the SSE timer or the event subscriber.
    if (error instanceof ZodError) return { output: null };
    throw error;
  }
}

export function pendingApprovalCounts(services: Services) {
  const counts = new Map<string, number>();
  for (const { sessionId } of services.approvals.listPending()) {
    counts.set(sessionId, (counts.get(sessionId) ?? 0) + 1);
  }
  return counts;
}

export function affectsConversationCatalog(event: EventRecord) {
  if (event.eventType === "SESSION_CHAT") return event.payload.role === "user";
  return [
    "SESSION_CREATED",
    "SESSION_REPOSITORY_ATTACHED",
    "SESSION_FORKED",
    "SESSION_ORGANIZED",
    "PLAN_CREATED",
    "PLAN_APPROVED",
    "PLAN_REJECTED",
    "SESSION_PAUSED",
    "SESSION_RESUMED",
    "SESSION_CANCELLED",
    "MODE_CHANGED",
    "APPROVAL_REQUESTED",
    "APPROVAL_RESOLVED",
    "ESCALATED",
    "COMPLETED",
    "FAILED",
    "CHECKPOINT_RESTORED",
    "USER_STEERED",
  ].includes(event.eventType);
}

// Coalesce changes for a slow or disconnected client without buffering an event per token.
function eventFeed(
  subscribe: (notify: () => void) => () => void,
  snapshot: () => unknown,
  delay: number,
) {
  const stream = new PassThrough();
  let timer: NodeJS.Timeout | undefined;
  let dirty = true;
  function flush() {
    timer = undefined;
    if (!dirty || stream.destroyed || stream.writableNeedDrain) return;
    dirty = false;
    stream.write(`data: ${JSON.stringify(snapshot())}\n\n`);
  }
  const unsubscribe = subscribe(() => {
    dirty = true;
    if (!timer) timer = setTimeout(flush, delay);
  });
  stream.on("drain", flush);
  const heartbeat = setInterval(() => {
    if (!stream.writableNeedDrain) stream.write(": keep-alive\n\n");
  }, 15_000);
  const renew = setTimeout(() => stream.end(), 300_000);
  stream.once("close", () => {
    unsubscribe();
    clearInterval(heartbeat);
    clearTimeout(renew);
    clearTimeout(timer);
  });
  flush();
  return stream;
}

// Project edits need no conversation or agent event. Scope notifications to
// this installation and never send names, links or IDs over the update feed.
const projectListeners = new WeakMap<EventStore, Set<() => void>>();
export function notifyProjectCatalog(store: EventStore) {
  for (const notify of projectListeners.get(store) ?? []) notify();
}

export function workspaceUpdates(
  store: EventStore,
  sessionId?: string,
  improvement?: Services["improvement"],
  rpc?: Pick<JsonRpcHost, "subscribeIde">,
) {
  const initial = !!sessionId;
  let ide: IdePresence | undefined;
  let tasks = false,
    projectCatalog = false;
  let catalog = true,
    output = initial,
    messages = initial,
    route = initial,
    operations = initial,
    review = initial;
  return eventFeed(
    (notify) => {
      const listeners = projectListeners.get(store) ?? new Set<() => void>();
      projectListeners.set(store, listeners);
      const changed = () => {
        projectCatalog = true;
        notify();
      };
      listeners.add(changed);
      const stopIde = sessionId
        ? rpc?.subscribeIde(sessionId, (current) => {
            ide = current;
            notify();
          })
        : undefined;
      const stop = improvement?.subscribe(() => {
        tasks = true;
        notify();
      });
      const detach = store.subscribe("*", (event) => {
        catalog ||= affectsConversationCatalog(event);
        projectCatalog ||=
          event.eventType === "SESSION_CREATED" ||
          event.eventType === "SESSION_REPOSITORY_ATTACHED";
        tasks ||= /^(?:TASK_|CHECKPOINT_|MODEL_REQUESTED$|AGENT_RECOVERED$)/.test(event.eventType);
        if (event.sessionId === sessionId) {
          const type = event.eventType;
          output ||= affectsOutput(event);
          messages ||= isTranscriptEvent(event);
          route ||= affectsTaskRoute(type);
          operations ||=
            type === "NODE_ACTIVITY"
              ? ["node_connected", "node_disconnected"].includes(String(event.payload.kind))
              : affectsWorkspaceControls(type);
          review ||= type === "REVIEW_COMMENTED";
        }
        if (catalog || tasks || output || messages || route || operations || review) notify();
      });
      return () => {
        listeners.delete(changed);
        stopIde?.();
        stop?.();
        detach();
      };
    },
    (): WorkspaceUpdates => {
      const changes = {
        catalog,
        ...(ide ? { ide } : {}),
        ...(improvement ? { improvementAvailable: true } : {}),
        ...(tasks ? { tasks: true } : {}),
        ...(projectCatalog ? { projectCatalog: true } : {}),
        ...(output && sessionId ? outputUpdate(store, sessionId) : {}),
        project: messages || route || operations || review,
        messages,
        route,
        operations,
        review,
      };
      projectCatalog = output = tasks = catalog = messages = route = operations = review = false;
      ide = undefined;
      return changes;
    },
    15,
  );
}

// A browser subscribes only while its diagnostics drawer is open. No event payloads,
// commands, terminal text, or model reasoning are part of this projection.
export function workspaceDiagnostics(store: EventStore, bus: DeltaBus, id: string) {
  return eventFeed(
    (notify) => {
      const events = store.subscribe(id, (event) => {
        if (event.eventType !== "SESSION_CHAT") notify();
      });
      const deltas = bus.subscribe(id, (delta) => {
        if (delta.kind === "terminal.delta") notify();
      });
      return () => {
        events();
        deltas();
      };
    },
    (): WorkspaceDiagnostics => ({
      events: store.diagnosticEvents(id),
      terminal: bus
        .recent(id, 100)
        .filter((d) => d.kind === "terminal.delta")
        .slice(-30)
        .reverse()
        .map((d) => ({
          stream: d.stream ?? "stdout",
          timestamp: d.timestamp,
          bytes: Buffer.byteLength(d.chunk),
        })),
    }),
    250,
  );
}
