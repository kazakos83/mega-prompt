import { runMigrations } from "./db.ts";
import { config } from "./config.ts";
import { syncAgentsToDb } from "./agent-config.ts";
import { startBot } from "./bot.ts";
import { startDashboard } from "./dashboard/server.ts";
import { startScheduler } from "./scheduler.ts";
import { startSuggestions } from "./suggestions.ts";
import { decay } from "./memory.ts";
import { pruneAudit } from "./audit.ts";

// Entry point. Boots the orchestrator process: applies migrations, starts the
// Telegram bridge, the dashboard API, the scheduler, and the periodic
// background jobs (memory consolidation/decay, audit prune, suggestions).
//
// Five processes, one database: this is the orchestrator (main process). The
// dashboard UI (vite) and the voice war room runtime (python) are separate
// processes that coordinate purely through store/claudeclaw.db. No bus, no
// Redis, no IPC layer.

async function main(): Promise<void> {
  console.log("ClaudeClaw V3 — booting orchestrator…");

  const ran = runMigrations();
  if (ran.length) console.log(`[db] applied migrations: ${ran.join(", ")}`);

  // Project the folder-based agents into the registry table.
  syncAgentsToDb();

  startDashboard();
  startScheduler();
  startSuggestions();
  startBot();

  // Daily housekeeping: memory decay + audit retention prune.
  setInterval(
    () => {
      const decayed = decay();
      const pruned = pruneAudit();
      if (decayed || pruned) console.log(`[housekeeping] decayed ${decayed} memories, pruned ${pruned} audit rows`);
    },
    24 * 60 * 60 * 1000,
  );

  console.log("ClaudeClaw V3 is up. Text your Telegram bot to begin.");
  console.log(`Kill switches live in .env and hot-reload in ~2s.`);
}

main().catch((err) => {
  console.error("Fatal boot error:", err);
  process.exit(1);
});
