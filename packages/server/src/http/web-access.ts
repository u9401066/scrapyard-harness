// One-time device approval is independent of project session identity.
import { createHash, randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { WorkflowConflictError } from "../errors.js";

const ttl = 5 * 60_000;
const day = 24 * 60 * 60_000;
const deviceLifetime = 365 * day;
const devicePrefix = "sydw_";
const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const session = "/v1/sessions/[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}";
const item = "[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}";
const allowedRead = new RegExp(
  `^(?:/v1/(?:models|workspace/(?:updates|projects|tasks|integrations)|sessions)|${session}(?:/(?:messages|task-route|checkpoints|activity|review|workbench|diagnostics|context|draft|side-chats(?:/${item})?))?)$`,
);
const allowedWrite = new RegExp(
  `^(?:/v1/workspace/(?:tasks|integrations|recipes|workflow|projects/(?:groups|sync|open|verify|source|work|github))|/v1/sessions|${session}/(?:chat|side-chats|organize|branch|draft|repository|approval|act|pause|continue|stop|review/comments|steer|retry|answer-now|thinking(?:/more)?|compact|context-policy|ultracode|queue|fork|git/land|node/sync|goals/revise|goals/verify|approvals/${item}|evolution/(?:propose|${item}/(?:replay|apply))))$`,
);
const clearQueue = new RegExp(`^${session}/queue$`);

export class WebAccess {
  constructor(private readonly db: DatabaseSync) {}
  start() {
    const now = Date.now();
    this.db.prepare("DELETE FROM web_pairing WHERE expires <= ?").run(now);
    const { count } = this.db.prepare("SELECT count(*) AS count FROM web_pairing").get() as {
      count: number;
    };
    if (count >= 128) throw new WorkflowConflictError("Too many pending browser connections");
    const code = randomBytes(5).toString("hex").toUpperCase();
    const proof = randomBytes(32).toString("base64url");
    this.db
      .prepare("INSERT INTO web_pairing(code,proof_hash,expires,approved) VALUES(?,?,?,0)")
      .run(code, digest(proof), now + ttl);
    return { code, proof };
  }
  static approve(db: DatabaseSync, code: string) {
    if (
      !/^[\da-f]{10}$/i.test(code) ||
      !db
        .prepare("UPDATE web_pairing SET approved=1 WHERE code=? AND expires>? AND approved=0")
        .run(code.toUpperCase(), Date.now()).changes
    ) {
      throw new WorkflowConflictError("Browser code expired, unknown or already approved");
    }
  }
  approve(code: string) {
    WebAccess.approve(this.db, code);
  }
  redeem(proof: string) {
    const now = Date.now(),
      hash = digest(proof);
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const pairing = this.db
        .prepare("SELECT approved FROM web_pairing WHERE proof_hash=? AND expires>?")
        .get(hash, now);
      if (!pairing?.approved) {
        this.db.exec("COMMIT");
        return { state: pairing ? ("pending" as const) : ("expired" as const) };
      }
      this.db.prepare("DELETE FROM web_pairing WHERE proof_hash=?").run(hash);
      const device = this.issueDevice();
      this.db.exec("COMMIT");
      return { state: "approved" as const, ...device };
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
  issueDevice() {
    const now = Date.now();
    const token = devicePrefix + randomBytes(32).toString("base64url");
    const expiresAt = now + deviceLifetime;
    this.db.prepare("DELETE FROM web_devices WHERE expires_at<=?").run(now);
    this.db
      .prepare("INSERT INTO web_devices(token_hash,expires_at) VALUES(?,?)")
      .run(digest(token), expiresAt);
    return { token, expiresAt };
  }
  isDeviceToken(token?: string) {
    return token?.startsWith(devicePrefix) === true;
  }
  deviceExpiry(token: string | undefined): number | undefined {
    if (!token || !this.isDeviceToken(token)) return;
    const now = Date.now(),
      hash = digest(token);
    const row = this.db
      .prepare("SELECT expires_at FROM web_devices WHERE token_hash=? AND expires_at>?")
      .get(hash, now);
    if (!row) return;
    const expires = Number(row.expires_at);
    if (expires > now + deviceLifetime - day) return expires;
    const renewed = now + deviceLifetime;
    const updated = this.db
      .prepare(
        "UPDATE web_devices SET expires_at=MAX(expires_at,?) WHERE token_hash=? AND expires_at>?",
      )
      .run(renewed, hash, now);
    return updated.changes ? renewed : undefined;
  }
  forget(token: string) {
    this.db.prepare("DELETE FROM web_devices WHERE token_hash=?").run(digest(token));
  }
  accepts(token: string | undefined, method: string, path: string) {
    const paths = { GET: allowedRead, POST: allowedWrite, DELETE: clearQueue };
    if (
      !token ||
      !(method === "GET" || method === "POST" || method === "DELETE") ||
      !paths[method].test(path)
    )
      return false;
    return this.deviceExpiry(token) !== undefined;
  }
}
