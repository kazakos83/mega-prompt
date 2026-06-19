import { createServer } from "node:http";
import { getDb } from "../db.ts";
import { config } from "../config.ts";
import { recentHive } from "../hive.ts";
import { queryAudit } from "../audit.ts";
import { isEnabled } from "../kill-switches.ts";

// The dashboard's API server. It's embedded in the orchestrator process and
// serves JSON the Vite-built dashboard renders: the three Hive Mind views,
// mission queue, audit log, memory, and open suggestions. Mutations are gated
// by the DASHBOARD_MUTATIONS_ENABLED kill switch.

function json(res: any, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": "*",
  });
  res.end(payload);
}

export function startDashboard(): void {
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", `http://localhost:${config.httpPort}`);
    const db = getDb();

    try {
      switch (url.pathname) {
        case "/api/health":
          return json(res, 200, { ok: true, version: "3.0.0" });

        // Hive Mind: list / 2D graph / 3D brain all read this stream.
        case "/api/hive":
          return json(res, 200, recentHive(Number(url.searchParams.get("limit") ?? 100)));

        case "/api/agents":
          return json(res, 200, db.prepare("SELECT * FROM agents").all());

        case "/api/missions":
          return json(
            res,
            200,
            db.prepare("SELECT * FROM mission_tasks ORDER BY priority, ts DESC LIMIT 200").all(),
          );

        case "/api/memory":
          return json(
            res,
            200,
            db.prepare("SELECT id, text, importance, salience, pinned, agent_id FROM memory ORDER BY salience DESC LIMIT 200").all(),
          );

        case "/api/audit":
          return json(res, 200, queryAudit({ limit: 200 }));

        case "/api/suggestions":
          return json(
            res,
            200,
            db.prepare("SELECT * FROM suggestions WHERE status = 'open' ORDER BY ts DESC").all(),
          );

        case "/api/switches":
          return json(res, 200, {
            LLM_SPAWN_ENABLED: isEnabled("LLM_SPAWN_ENABLED"),
            WARROOM_TEXT_ENABLED: isEnabled("WARROOM_TEXT_ENABLED"),
            WARROOM_VOICE_ENABLED: isEnabled("WARROOM_VOICE_ENABLED"),
            DASHBOARD_MUTATIONS_ENABLED: isEnabled("DASHBOARD_MUTATIONS_ENABLED"),
            MISSION_AUTO_ASSIGN_ENABLED: isEnabled("MISSION_AUTO_ASSIGN_ENABLED"),
            SCHEDULER_ENABLED: isEnabled("SCHEDULER_ENABLED"),
          });

        // Example mutation: pin a memory. Gated by the kill switch.
        case "/api/memory/pin": {
          if (!isEnabled("DASHBOARD_MUTATIONS_ENABLED")) {
            return json(res, 403, { error: "DASHBOARD_MUTATIONS_ENABLED is false." });
          }
          const id = Number(url.searchParams.get("id"));
          db.prepare("UPDATE memory SET pinned = 1 WHERE id = ?").run(id);
          return json(res, 200, { ok: true });
        }

        default:
          return json(res, 404, { error: "not found" });
      }
    } catch (err) {
      return json(res, 500, { error: (err as Error).message });
    }
  });

  server.listen(config.httpPort, () => {
    console.log(`[dashboard] API on http://localhost:${config.httpPort} (run "npm run dashboard" for the UI)`);
  });
}
