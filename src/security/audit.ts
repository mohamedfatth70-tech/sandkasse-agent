import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";

export type AuditEvent =
  | "session.start"
  | "tool.requested"
  | "tool.validation_failed"
  | "tool.denied"
  | "tool.approval_requested"
  | "tool.approved"
  | "tool.rejected"
  | "tool.executed"
  | "tool.failed"
  | "context.summarized"
  | "skill.loaded"
  | "skill.rejected"
  | "policy.changed"
  | "security.violation";

export interface AuditRecord {
  ts: string;
  seq: number;
  event: AuditEvent;
  sessionId: string;
  tool?: string;
  data?: Record<string, unknown>;
  prevHash: string;
  hash: string;
}

/**
 * Append-only JSONL audit log. Each record is hash-chained to the previous one so
 * tampering with earlier lines is detectable via verifyChain().
 */
export class AuditLog {
  private seq = 0;
  private prevHash = "GENESIS";
  private readonly listeners = new Set<(r: AuditRecord) => void>();

  constructor(private readonly filePath: string | null) {
    if (filePath) {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      if (fs.existsSync(filePath)) {
        const lines = fs.readFileSync(filePath, "utf8").split("\n").filter(Boolean);
        const last = lines[lines.length - 1];
        if (last) {
          try {
            const rec = JSON.parse(last) as AuditRecord;
            this.seq = rec.seq;
            this.prevHash = rec.hash;
          } catch {
            /* corrupted tail: keep going with fresh chain, verifyChain will flag it */
          }
        }
      }
    }
  }

  onRecord(fn: (r: AuditRecord) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  record(event: AuditEvent, sessionId: string, data?: Record<string, unknown>, tool?: string): AuditRecord {
    const base = {
      ts: new Date().toISOString(),
      seq: ++this.seq,
      event,
      sessionId,
      ...(tool ? { tool } : {}),
      ...(data ? { data: sanitize(data) } : {}),
      prevHash: this.prevHash,
    };
    const hash = createHash("sha256").update(JSON.stringify(base)).digest("hex");
    const rec: AuditRecord = { ...base, hash };
    this.prevHash = hash;
    if (this.filePath) fs.appendFileSync(this.filePath, JSON.stringify(rec) + "\n", { mode: 0o600 });
    for (const l of this.listeners) {
      try {
        l(rec);
      } catch {
        /* listener errors must never break auditing */
      }
    }
    return rec;
  }

  static verifyChain(filePath: string): { ok: boolean; brokenAt?: number } {
    const lines = fs.readFileSync(filePath, "utf8").split("\n").filter(Boolean);
    let prev = "GENESIS";
    for (const line of lines) {
      const rec = JSON.parse(line) as AuditRecord;
      const { hash, ...base } = rec;
      const expected = createHash("sha256").update(JSON.stringify(base)).digest("hex");
      if (rec.prevHash !== prev || expected !== hash) return { ok: false, brokenAt: rec.seq };
      prev = hash;
    }
    return { ok: true };
  }
}

const MAX_FIELD = 2000;
const SECRET_KEY = /(api[-_]?key|token|secret|password|authorization)/i;

/** Truncate large values and redact secret-looking keys before persisting. */
export function sanitize(value: unknown, depth = 0): Record<string, unknown> {
  const walk = (v: unknown, d: number): unknown => {
    if (typeof v === "string") return v.length > MAX_FIELD ? v.slice(0, MAX_FIELD) + `…[+${v.length - MAX_FIELD} chars]` : v;
    if (v === null || typeof v !== "object") return v;
    if (d > 5) return "[depth-limit]";
    if (Array.isArray(v)) return v.slice(0, 50).map((x) => walk(x, d + 1));
    const out: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
      out[k] = SECRET_KEY.test(k) ? "[REDACTED]" : walk(val, d + 1);
    }
    return out;
  };
  return walk(value, depth) as Record<string, unknown>;
}
