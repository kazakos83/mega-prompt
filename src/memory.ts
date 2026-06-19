import { GoogleGenerativeAI } from "@google/generative-ai";
import { getDb } from "./db.ts";
import { config } from "./config.ts";
import { hiveLog } from "./hive.ts";
import { similarMemoryIds, storeEmbedding } from "./embeddings.ts";

// Three-layer hybrid memory (Tier 3).
//   Layer 1: FTS5 keyword search over memory.text
//   Layer 2: embedding cosine similarity
//   Layer 3: salience-weighted ranking (+ pinned boost)
// The three result sets are merged, deduped, and the top 10 are injected into
// the agent's system context. A relevance feedback step nudges salience after
// the response based on which memories the agent actually used.

export interface MemoryRow {
  id: number;
  text: string;
  importance: number;
  salience: number;
  pinned: number;
  agent_id: string | null;
}

let _client: GoogleGenerativeAI | null = null;
function gemini(): GoogleGenerativeAI {
  if (!_client) _client = new GoogleGenerativeAI(config.memory.geminiKey);
  return _client;
}

// --- write path -------------------------------------------------------------

export async function addMemory(opts: {
  text: string;
  agentId?: string | null;
  importance?: number;
  sourceTurn?: number;
}): Promise<number> {
  const db = getDb();
  const info = db
    .prepare(
      `INSERT INTO memory (agent_id, text, importance, salience, source_turn)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .run(
      opts.agentId ?? null,
      opts.text,
      opts.importance ?? 0.5,
      opts.importance ?? 0.5,
      opts.sourceTurn ?? null,
    );
  const id = Number(info.lastInsertRowid);
  // Tier 3: generate the embedding on write.
  try {
    await storeEmbedding(id, opts.text);
  } catch (err) {
    // Embedding failure shouldn't lose the fact; keyword + salience still work.
    console.warn(`[memory] embedding failed for #${id}:`, (err as Error).message);
  }
  hiveLog({ agentId: opts.agentId ?? "main", event: "memory_write", summary: opts.text.slice(0, 80) });
  return id;
}

// --- read path: three-layer retrieval --------------------------------------

export async function retrieve(query: string, agentId: string, topN = 10): Promise<MemoryRow[]> {
  const db = getDb();
  const scores = new Map<number, number>();

  // Layer 1: FTS5 keyword search. Escape the query into a safe OR of tokens.
  const tokens = query
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((t) => t.length > 2);
  if (tokens.length) {
    const match = tokens.map((t) => `"${t}"`).join(" OR ");
    try {
      const ftsRows = db
        .prepare(
          `SELECT m.id, bm25(memory_fts) AS rank
             FROM memory_fts JOIN memory m ON m.id = memory_fts.rowid
            WHERE memory_fts MATCH ? ORDER BY rank LIMIT 30`,
        )
        .all(match) as Array<{ id: number; rank: number }>;
      // bm25 returns lower = better; convert to a 0..1-ish positive score.
      ftsRows.forEach((r, i) => bump(scores, r.id, 1 - i / 30));
    } catch {
      // Malformed FTS query — skip layer 1 rather than fail the whole turn.
    }
  }

  // Layer 2: embedding similarity.
  try {
    const sim = await similarMemoryIds(query, 20);
    for (const s of sim) bump(scores, s.memoryId, s.score);
  } catch (err) {
    console.warn("[memory] embedding query failed:", (err as Error).message);
  }

  if (scores.size === 0) {
    // Cold start / no matches: fall back to the most salient pinned memories.
    return db
      .prepare(
        `SELECT * FROM memory WHERE agent_id IS ? OR agent_id IS NULL
          ORDER BY pinned DESC, salience DESC LIMIT ?`,
      )
      .all(agentId, topN) as MemoryRow[];
  }

  // Layer 3: salience + pinned boost, then merge/sort/top-N.
  const ids = [...scores.keys()];
  const rows = db
    .prepare(`SELECT * FROM memory WHERE id IN (${ids.map(() => "?").join(",")})`)
    .all(...ids) as MemoryRow[];

  const ranked = rows
    .map((r) => ({
      row: r,
      score: (scores.get(r.id) ?? 0) + r.salience * 0.5 + (r.pinned ? 1 : 0),
    }))
    .sort((a, b) => b.score - a.score)
    .slice(0, topN)
    .map((x) => x.row);

  return ranked;
}

// Build the "Relevant memories" block injected into the agent's system context.
export async function memoryContextBlock(query: string, agentId: string): Promise<string> {
  const rows = await retrieve(query, agentId);
  if (rows.length === 0) return "";
  const lines = rows.map((r) => `- (#${r.id}) ${r.text}`).join("\n");
  return `Relevant memories (use only if pertinent):\n${lines}`;
}

// --- relevance feedback loop ------------------------------------------------

// After the agent responds, ask Gemini Flash which memory ids it actually used,
// and bump their salience so useful memories surface more readily next time.
export async function relevanceFeedback(opts: {
  offered: MemoryRow[];
  response: string;
}): Promise<void> {
  if (opts.offered.length === 0 || !config.memory.geminiKey) return;
  const model = gemini().getGenerativeModel({ model: config.memory.fastModel });
  const list = opts.offered.map((m) => `#${m.id}: ${m.text}`).join("\n");
  const prompt =
    `An agent was offered these memories:\n${list}\n\n` +
    `It produced this response:\n${opts.response}\n\n` +
    `Which memory ids did the response actually use? ` +
    `Reply with a comma-separated list of bare numbers, or "none".`;
  let usedIds: number[] = [];
  try {
    const res = await model.generateContent(prompt);
    usedIds = (res.response.text().match(/\d+/g) ?? []).map(Number);
  } catch {
    return;
  }
  if (usedIds.length === 0) return;
  const db = getDb();
  const stmt = db.prepare(
    `UPDATE memory SET salience = MIN(1.0, salience + 0.1), last_used_at = datetime('now')
      WHERE id = ?`,
  );
  const tx = db.transaction((ids: number[]) => ids.forEach((id) => stmt.run(id)));
  tx(usedIds);
}

// --- decay ------------------------------------------------------------------

// Old, unused, unpinned memories slowly lose salience. Run periodically.
export function decay(): number {
  const db = getDb();
  return db
    .prepare(
      `UPDATE memory SET salience = MAX(0.0, salience - 0.02)
        WHERE pinned = 0 AND (last_used_at IS NULL OR last_used_at < datetime('now', '-7 days'))`,
    )
    .run().changes;
}

function bump(map: Map<number, number>, id: number, by: number): void {
  map.set(id, (map.get(id) ?? 0) + by);
}
