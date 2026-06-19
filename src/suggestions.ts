import { GoogleGenerativeAI } from "@google/generative-ai";
import { getDb } from "./db.ts";
import { config } from "./config.ts";

// Suggestions feature. A periodic job (default every 24h) spots overloaded
// agents and proposes spinning up a new one. It is a gentle nudge surfaced in
// the dashboard, not auto-execution — the user decides whether to act.

function median(nums: number[]): number {
  if (nums.length === 0) return 0;
  const sorted = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export async function runSuggestions(): Promise<void> {
  if (!config.suggestions.enabled) return;
  const db = getDb();

  // 1. Count conversation turns per agent over the last 7 days.
  const counts = db
    .prepare(
      `SELECT agent_id, COUNT(*) AS n FROM conversation_log
        WHERE agent_id IS NOT NULL AND role = 'assistant'
          AND ts >= datetime('now', '-7 days')
        GROUP BY agent_id`,
    )
    .all() as Array<{ agent_id: string; n: number }>;

  if (counts.length < 2) return;
  const med = median(counts.map((c) => c.n));
  if (med === 0) return;

  // 2. Flag any agent more than 2x the median.
  const overloaded = counts.filter((c) => c.n > med * 2);
  if (overloaded.length === 0 || !config.memory.geminiKey) return;

  const gemini = new GoogleGenerativeAI(config.memory.geminiKey);
  const model = gemini.getGenerativeModel({ model: config.memory.fastModel });

  for (const agent of overloaded) {
    // 3. Cluster the overloaded agent's recent turns.
    const turns = db
      .prepare(
        `SELECT content FROM conversation_log
          WHERE agent_id = ? AND role = 'assistant' AND ts >= datetime('now', '-7 days')
          ORDER BY ts DESC LIMIT 50`,
      )
      .all(agent.agent_id) as Array<{ content: string }>;

    const prompt =
      `Agent "${agent.agent_id}" handled ${agent.n} tasks this week ` +
      `(more than 2x the team median of ${med}). Here are recent outputs:\n\n` +
      turns.map((t, i) => `${i + 1}. ${t.content.slice(0, 200)}`).join("\n") +
      `\n\nWhat categories of work is this agent doing? Are any categories distinct ` +
      `enough to be a separate agent? If yes, propose ONE new agent (id, display ` +
      `name, one-line description). If no, reply exactly "NO_SPLIT".`;

    try {
      const res = await model.generateContent(prompt);
      const body = res.response.text().trim();
      if (body.includes("NO_SPLIT")) continue;
      db.prepare(
        `INSERT INTO suggestions (kind, overloaded_agent, body) VALUES ('new_agent', ?, ?)`,
      ).run(agent.agent_id, body);
    } catch {
      // Skip this agent on error; try again next run.
    }
  }
}

export function startSuggestions(): void {
  if (!config.suggestions.enabled) return;
  const ms = config.suggestions.intervalHours * 60 * 60 * 1000;
  setInterval(() => void runSuggestions(), ms);
  console.log(`[suggestions] started (every ${config.suggestions.intervalHours}h)`);
}
