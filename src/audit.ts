import { getDb } from "./db.ts";
import { config } from "./config.ts";

// Append-only audit log. Every state-changing action — tool calls, kill switch
// flips, exfil blocks, scheduled runs — writes one row. Nothing updates or
// deletes rows except the daily retention prune.

export type ActorType = "agent" | "user" | "system" | "scheduler";

export interface AuditEntry {
  actorType: ActorType;
  actorId?: string;
  action: string; // "tool_call" | "kill_switch_flip" | "exfil_block" | "spawn" ...
  target?: string;
  payload?: unknown;
}

export function audit(entry: AuditEntry): void {
  const db = getDb();
  db.prepare(
    `INSERT INTO audit_log (actor_type, actor_id, action, target, payload_json)
     VALUES (?, ?, ?, ?, ?)`,
  ).run(
    entry.actorType,
    entry.actorId ?? null,
    entry.action,
    entry.target ?? null,
    entry.payload === undefined ? null : JSON.stringify(entry.payload),
  );
}

// Answer "what happened at 2pm yesterday?" style questions.
export function queryAudit(opts: { since?: string; action?: string; limit?: number } = {}) {
  const db = getDb();
  const clauses: string[] = [];
  const params: unknown[] = [];
  if (opts.since) {
    clauses.push("ts >= ?");
    params.push(opts.since);
  }
  if (opts.action) {
    clauses.push("action = ?");
    params.push(opts.action);
  }
  const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
  params.push(opts.limit ?? 200);
  return db
    .prepare(`SELECT * FROM audit_log ${where} ORDER BY ts DESC LIMIT ?`)
    .all(...params);
}

// Daily prune to the configured retention window.
export function pruneAudit(): number {
  const db = getDb();
  const result = db
    .prepare(
      `DELETE FROM audit_log WHERE ts < datetime('now', ?)`,
    )
    .run(`-${config.safety.auditRetentionDays} days`);
  return result.changes;
}
