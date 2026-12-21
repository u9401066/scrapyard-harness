import { createHash, randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { acpCode, acpToken } from "@scrapyard/protocol/acp";
import { WorkflowConflictError } from "../errors.js";

const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const lifetime = 30 * 86_400_000;

export class AcpAccess {
  constructor(private readonly db: DatabaseSync) {}

  start() {
    const now = Date.now();
    this.db.prepare("DELETE FROM acp_devices WHERE expires_at <= ?").run(now);
    const count = this.db
      .prepare("SELECT count(*) AS n FROM acp_devices WHERE token_hash IS NULL")
      .get();
    if (Number(count?.n) >= 128) throw new WorkflowConflictError("Too many pending chat devices");
    const code = "CHAT-" + randomBytes(5).toString("hex").toUpperCase();
    const proof = randomBytes(32).toString("base64url");
    this.db
      .prepare("INSERT INTO acp_devices(code,proof_hash,expires_at) VALUES(?,?,?)")
      .run(code, hash(proof), now + 300_000);
    return { code, proof };
  }
  approve(code: string, repoId?: string) {
    if (
      !acpCode.test(code) ||
      !this.db
        .prepare(
          "UPDATE acp_devices SET approved=1,repo_id=? WHERE code=? AND expires_at>? AND approved=0",
        )
        .run(repoId ?? null, code, Date.now()).changes
    )
      throw new WorkflowConflictError("Chat code expired, unknown or already approved");
  }
  redeem(proof: string) {
    const now = Date.now();
    const token = "syda_" + randomBytes(32).toString("base64url");
    const expiresAt = now + lifetime;
    const record = this.db
      .prepare(
        "UPDATE acp_devices SET token_hash=?,proof_hash=NULL,expires_at=? WHERE proof_hash=? AND approved=1 AND expires_at>? RETURNING repo_id",
      )
      .get(hash(token), expiresAt, hash(proof), now);
    if (record) return { state: "approved" as const, token, expiresAt, repoId: record.repo_id };
    const pending = this.db
      .prepare("SELECT 1 FROM acp_devices WHERE proof_hash=? AND expires_at>?")
      .get(hash(proof), now);
    return { state: pending ? ("pending" as const) : ("expired" as const) };
  }
  get(token: string) {
    if (!acpToken.test(token)) return;
    const row = this.db
      .prepare("SELECT repo_id FROM acp_devices WHERE token_hash=? AND expires_at>?")
      .get(hash(token), Date.now());
    if (!row) return;
    return {
      owner: hash("acp-owner:" + token),
      repoId: typeof row.repo_id === "string" ? row.repo_id : null,
    };
  }
  revoke(token: string) {
    return (
      acpToken.test(token) &&
      this.db.prepare("DELETE FROM acp_devices WHERE token_hash=?").run(hash(token)).changes === 1
    );
  }
  revokeByCode(code: string) {
    if (
      !acpCode.test(code) ||
      !this.db.prepare("DELETE FROM acp_devices WHERE code=?").run(code).changes
    )
      throw new WorkflowConflictError("Unknown chat device");
  }
}
