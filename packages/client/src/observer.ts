// SPDX-License-Identifier: Apache-2.0
import {
  type ObserverGrant,
  type ObserverPair,
  type ObserverSnapshot,
  type ObserverTask,
  observerCode,
  observerLimit,
  observerStates,
  observerToken,
} from "@scrapyard/protocol/observer";

export function observerOrigin(input: string): string {
  const url = new URL(input);
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (
    !((loopback && url.protocol === "http:") || url.protocol === "https:") ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash ||
    /[?#]/.test(input)
  )
    throw new Error("Use an HTTPS origin or loopback HTTP.");
  return url.origin;
}

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
function valid(ok: unknown): asserts ok {
  if (!ok) throw new Error("Invalid observer response");
}
async function fields(response: Response) {
  const body: unknown = await response.json();
  valid(body && typeof body === "object" && !Array.isArray(body));
  return body as Record<string, unknown>;
}
function count(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}
function task(item: Partial<ObserverTask>): ObserverTask {
  const { id, repository, state, decisions, done, total, updatedAt } = item;
  valid(
    typeof id === "string" &&
      uuid.test(id) &&
      typeof repository === "string" &&
      repository.length > 0 &&
      repository.length <= 128 &&
      state &&
      observerStates.includes(state) &&
      count(decisions) &&
      count(done) &&
      count(total) &&
      count(updatedAt) &&
      done <= total,
  );
  return { id, repository, state, decisions, done, total, updatedAt };
}

export class ObserverError extends Error {
  readonly status: number;
  constructor(status: number) {
    super("Observer request failed (" + status + ")");
    this.status = status;
  }
}

export class ObserverClient {
  readonly origin: string;
  private readonly fetcher: typeof fetch;
  constructor(origin: string, fetcher: typeof fetch = fetch) {
    this.origin = observerOrigin(origin);
    this.fetcher = fetcher;
  }
  private async request(path: string, method: string, token?: string, proof?: string) {
    if (token !== undefined) valid(observerToken.test(token));
    const result = await this.fetcher(this.origin + "/v1/observer/" + path, {
      method,
      redirect: "error",
      credentials: "omit",
      signal: AbortSignal.timeout(7000),
      headers: {
        ...(token ? { authorization: "Bearer " + token } : {}),
        ...(proof ? { "content-type": "application/json" } : {}),
      },
      ...(proof ? { body: JSON.stringify({ proof }) } : {}),
    });
    if (!result.ok) throw new ObserverError(result.status);
    return result;
  }
  async pair(): Promise<ObserverPair> {
    const { code, proof } = await fields(await this.request("pair", "POST"));
    valid(
      typeof code === "string" &&
        observerCode.test(code) &&
        typeof proof === "string" &&
        /^[A-Za-z0-9_-]{43}$/.test(proof),
    );
    return { code, proof };
  }
  async redeem(proof: string): Promise<ObserverGrant | null> {
    valid(/^[A-Za-z0-9_-]{43}$/.test(proof));
    const result = await this.request("redeem", "POST", undefined, proof);
    if (result.status === 202) return null;
    const { state, token, expiresAt } = await fields(result);
    valid(
      state === "approved" &&
        typeof token === "string" &&
        observerToken.test(token) &&
        count(expiresAt),
    );
    return { token, expiresAt };
  }
  async tasks(token: string): Promise<ObserverSnapshot> {
    const { tasks, remaining } = await fields(await this.request("tasks", "GET", token));
    valid(Array.isArray(tasks) && tasks.length <= observerLimit && count(remaining));
    return { tasks: tasks.map(task), remaining };
  }
  async revoke(token: string): Promise<void> {
    await this.request("device", "DELETE", token);
  }
}

export function observerConversation(webOrigin: string, id: string): string {
  valid(uuid.test(id));
  const url = new URL("/workspaces", observerOrigin(webOrigin));
  url.searchParams.set("session", id);
  return url.href;
}
