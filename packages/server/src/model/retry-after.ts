// SPDX-License-Identifier: Apache-2.0
import { nativeInferenceFetch } from "../local-network.js";
// Only an explicit rejection is safe to retry here. Never replay a stream or tool batch.
export const retryWindowMs = 30_000;
export function retryAfterMs(response: Response, now = Date.now()): number | undefined {
  const header = response.headers.get("retry-after")?.trim();
  if (!header) return;
  if (/^\d+$/.test(header)) {
    const milliseconds = Number(header) * 1000;
    // Too long to represent still means wait. Returning undefined would
    // trigger ACT's short default backoff and retry ahead of the provider.
    return Number.isSafeInteger(milliseconds) ? milliseconds : Number.MAX_SAFE_INTEGER;
  }
  if (!/^(Mon|Tue|Wed|Thu|Fri|Sat|Sun), /i.test(header)) return;
  const when = Date.parse(header);
  return Number.isFinite(when) ? Math.max(0, when - now) : undefined;
}
export function waitForRetry(ms: number, signal?: AbortSignal | null): Promise<void> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", stop);
      resolve();
    }, ms);
    function stop() {
      clearTimeout(timer);
      reject(signal?.reason);
    }
    signal?.addEventListener("abort", stop, { once: true });
  });
}

// CHAT and PLAN only repeat when the provider explicitly asks to wait.
// All attempts share the original timeout and the same serialized body.
export async function fetchCompletion(
  url: string,
  init: RequestInit,
  meter?: { beforeRequest(): void },
) {
  const deadline = Date.now() + retryWindowMs;
  for (let attempt = 0; ; attempt++) {
    init.signal?.throwIfAborted();
    meter?.beforeRequest();
    const response = await nativeInferenceFetch(url, init);
    if (attempt >= 2 || (response.status !== 429 && response.status !== 503)) return response;
    const delay = retryAfterMs(response);
    if (delay === undefined) return response;
    const wait = Math.max(200 * 2 ** attempt, delay);
    if (Date.now() + wait >= deadline) return response;
    await response.body?.cancel();
    await waitForRetry(wait, init.signal);
  }
}
