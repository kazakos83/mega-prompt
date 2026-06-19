import { getDb } from "./db.ts";
import { handleMessage } from "./orchestrator.ts";
import { isEnabled } from "./kill-switches.ts";
import { audit } from "./audit.ts";

// Minimal cron scheduler. scheduled_tasks holds 5-field cron expressions and a
// prompt. Every minute we check which tasks are due and dispatch their prompt
// to the assigned agent through the orchestrator. Gated by SCHEDULER_ENABLED.
//
// NOTE on cost: a task that fires every minute will spawn an agent every
// minute. The setup wizard and the dashboard both warn about high-frequency
// schedules. The user is responsible for monitoring spend.

interface ScheduledTask {
  id: number;
  agent_id: string;
  cron: string;
  prompt: string;
  enabled: number;
}

// Parse one cron field into a predicate against a value.
function fieldMatches(field: string, value: number): boolean {
  if (field === "*") return true;
  for (const part of field.split(",")) {
    if (part.includes("/")) {
      const [range, stepStr] = part.split("/");
      const step = Number(stepStr);
      if (range === "*") {
        if (value % step === 0) return true;
      }
    } else if (part.includes("-")) {
      const [lo, hi] = part.split("-").map(Number);
      if (value >= lo && value <= hi) return true;
    } else if (Number(part) === value) {
      return true;
    }
  }
  return false;
}

function cronDue(expr: string, now: Date): boolean {
  const [min, hr, dom, mon, dow] = expr.trim().split(/\s+/);
  if (!min || !hr || !dom || !mon || !dow) return false;
  return (
    fieldMatches(min, now.getMinutes()) &&
    fieldMatches(hr, now.getHours()) &&
    fieldMatches(dom, now.getDate()) &&
    fieldMatches(mon, now.getMonth() + 1) &&
    fieldMatches(dow, now.getDay())
  );
}

async function tick(): Promise<void> {
  if (!isEnabled("SCHEDULER_ENABLED")) return;
  const db = getDb();
  const now = new Date();
  const tasks = db
    .prepare("SELECT * FROM scheduled_tasks WHERE enabled = 1")
    .all() as ScheduledTask[];

  for (const task of tasks) {
    if (!cronDue(task.cron, now)) continue;
    audit({
      actorType: "scheduler",
      actorId: String(task.id),
      action: "scheduled_run",
      target: task.agent_id,
      payload: { cron: task.cron },
    });
    db.prepare("UPDATE scheduled_tasks SET last_run_at = datetime('now') WHERE id = ?").run(task.id);
    void handleMessage({
      channel: "scheduler",
      chatId: `cron:${task.id}`,
      text: task.prompt,
      explicitAgent: task.agent_id,
      origin: "scheduler",
    });
  }
}

let timer: NodeJS.Timeout | null = null;

export function startScheduler(): void {
  if (timer) return;
  // Align roughly to the minute, then fire every 60s.
  timer = setInterval(() => void tick(), 60_000);
  console.log("[scheduler] started (60s tick)");
}

export function stopScheduler(): void {
  if (timer) clearInterval(timer);
  timer = null;
}
