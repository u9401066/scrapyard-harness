// SPDX-License-Identifier: Apache-2.0
import { type AcpGrant, acpCode, acpFrameLimit, acpPaths, acpToken } from "@scrapyard/protocol/acp";
import { observerOrigin } from "./observer.js";

async function fields(response: Response) {
  const body: unknown = await response.json();
  if (!body || typeof body !== "object" || Array.isArray(body))
    throw new Error("Invalid chat response");
  return body as Record<string, unknown>;
}

export class AcpClient {
  readonly origin: string;
  constructor(origin: string) {
    this.origin = observerOrigin(origin);
  }
  private async request(path: string, grant?: string, proof?: string) {
    const response = await fetch(this.origin + path, {
      method: grant ? "DELETE" : "POST",
      credentials: "omit",
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
      headers: {
        ...(grant ? { authorization: "Bearer " + grant } : {}),
        ...(proof ? { "content-type": "application/json" } : {}),
      },
      ...(proof ? { body: JSON.stringify({ proof }) } : {}),
    });
    // The trusted operator can revoke this credential before the client signs out.
    if (!response.ok && !(grant && response.status === 401))
      throw new Error("Chat device request failed (" + response.status + ")");
    return response;
  }
  async pair(): Promise<{ code: string; proof: string }> {
    const { code, proof } = await fields(await this.request(acpPaths.pair));
    if (
      typeof code !== "string" ||
      !acpCode.test(code) ||
      typeof proof !== "string" ||
      !/^[A-Za-z0-9_-]{43}$/.test(proof)
    )
      throw new Error("Invalid chat challenge");
    return { code, proof };
  }
  async redeem(proof: string): Promise<AcpGrant | null> {
    if (!/^[A-Za-z0-9_-]{43}$/.test(proof)) throw new Error("Invalid challenge");
    const response = await this.request(acpPaths.redeem, undefined, proof);
    if (response.status === 202) return null;
    const { state, token, expiresAt, repoId } = await fields(response);
    if (
      state !== "approved" ||
      typeof token !== "string" ||
      !acpToken.test(token) ||
      typeof expiresAt !== "number" ||
      !Number.isSafeInteger(expiresAt) ||
      !(repoId === null || typeof repoId === "string")
    )
      throw new Error("Invalid chat grant");
    return { token, expiresAt, repoId };
  }
  async revoke(token: string) {
    if (!acpToken.test(token)) throw new Error("Invalid grant");
    await this.request(acpPaths.device, token);
  }
  connect(token: string, receive: (frame: string) => void, closed: () => void) {
    if (!acpToken.test(token)) throw new Error("Invalid grant");
    const url = new URL(acpPaths.socket, this.origin);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    const socket = new WebSocket(url);
    let ready = false;
    const close = () => socket.close();
    const timeout = setTimeout(close, 10_000);
    return new Promise<{ close: () => void; send: (line: string) => void }>((resolve, reject) => {
      const fail = () => {
        clearTimeout(timeout);
        reject(new Error("Cannot open chat. Check the server and pair again."));
      };
      socket.addEventListener("error", fail);
      socket.addEventListener("close", () => {
        fail();
        if (ready) closed();
      });
      socket.addEventListener("open", () => socket.send(JSON.stringify({ token })));
      socket.addEventListener("message", (event) => {
        const line: unknown = event.data;
        if (typeof line !== "string" || /[\r\n]/.test(line)) {
          close();
          return;
        }
        let frame: Record<string, unknown> | null;
        try {
          frame = JSON.parse(line);
        } catch {
          close();
          return;
        }
        if (!ready) {
          if (frame?.ready !== true) {
            close();
            return;
          }
          ready = true;
          clearTimeout(timeout);
          resolve({
            close,
            send: (text: string) => {
              if (
                new TextEncoder().encode(text).byteLength > acpFrameLimit ||
                socket.readyState !== 1
              )
                throw new Error("Chat frame unavailable");
              socket.send(text);
            },
          });
          return;
        }
        if (
          frame?.jsonrpc !== "2.0" ||
          (frame.method !== undefined && frame.method !== "session/update")
        ) {
          close();
          return;
        }
        receive(line);
      });
    });
  }
}
