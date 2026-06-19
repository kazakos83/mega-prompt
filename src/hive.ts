import { getDb } from "./db.ts";

// The Hive Mind log is the shared activity stream every agent reads from and
// writes to. It backs all three views: the list view (this table, raw), the
// 2D graph view (nodes = agents, edges from ref_json), and the 3D brain view
// (region lights up when an agent in that region fires).

// Each agent maps to a "region" of the 3D brain so the cinematic view can
// light up by area as agents fire.
export const AGENT_REGIONS: Record<string, string> = {
  main: "prefrontal",
  comms: "temporal-left",
  content: "occipital",
  ops: "motor",
  research: "parietal",
};

export type HiveEvent =
  | "spawned"
  | "responded"
  | "tool_call"
  | "memory_write"
  | "task_assigned"
  | "warroom"
  | "blocked";

export function hiveLog(opts: {
  agentId: string;
  event: HiveEvent;
  summary: string;
  ref?: unknown;
}): void {
  const db = getDb();
  db.prepare(
    `INSERT INTO hive_mind_log (agent_id, event, region, summary, ref_json)
     VALUES (?, ?, ?, ?, ?)`,
  ).run(
    opts.agentId,
    opts.event,
    AGENT_REGIONS[opts.agentId] ?? "association",
    opts.summary,
    opts.ref === undefined ? null : JSON.stringify(opts.ref),
  );
}

export function recentHive(limit = 100) {
  const db = getDb();
  return db
    .prepare(`SELECT * FROM hive_mind_log ORDER BY ts DESC LIMIT ?`)
    .all(limit);
}
