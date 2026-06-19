import { getDb } from "./db.ts";
import { config } from "./config.ts";
import { loadAgent, loadAllAgents } from "./agent-config.ts";
import { spawnAgent } from "./agent.ts";
import { autoAssign } from "./auto-assign.ts";
import { memoryContextBlock, relevanceFeedback, retrieve } from "./memory.ts";
import { guardOrNotice } from "./exfil-guard.ts";
import { KillSwitchError } from "./kill-switches.ts";
import { audit } from "./audit.ts";

// The orchestrator is the heart of the system. It receives messages from a
// bridge, decides which agent handles them, spawns the agent with full
// context, returns the response, and persists everything. It respects kill
// switches at every boundary and routes every outgoing message through the
// exfiltration guard.

export interface IncomingMessage {
  channel: string; // "telegram" | "dashboard" | "scheduler"
  chatId: string;
  text: string;
  explicitAgent?: string; // honored if the user @-mentioned an agent
  origin?: string;
}

export interface HandledMessage {
  agentId: string;
  text: string;
  ok: boolean;
}

// Resolve which agent should handle a message: honor an explicit addressee,
// otherwise auto-assign.
async function resolveAgent(msg: IncomingMessage): Promise<string> {
  if (msg.explicitAgent) {
    const known = loadAllAgents().some((a) => a.id === msg.explicitAgent);
    if (known) return msg.explicitAgent;
  }
  return autoAssign(msg.text);
}

function logTurn(opts: {
  channel: string;
  chatId: string;
  agentId: string | null;
  role: "user" | "assistant";
  content: string;
  meta?: unknown;
}): number {
  const db = getDb();
  const info = db
    .prepare(
      `INSERT INTO conversation_log (channel, chat_id, agent_id, role, content, meta_json)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(
      opts.channel,
      opts.chatId,
      opts.agentId,
      opts.role,
      opts.content,
      opts.meta === undefined ? null : JSON.stringify(opts.meta),
    );
  return Number(info.lastInsertRowid);
}

function missionSummary(agentId: string): string {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT title, status, priority FROM mission_tasks
        WHERE agent_id = ? AND status IN ('queued','in_progress','blocked')
        ORDER BY priority ASC, ts ASC LIMIT 10`,
    )
    .all(agentId) as Array<{ title: string; status: string; priority: number }>;
  if (rows.length === 0) return "No open tasks.";
  return rows.map((r) => `- [${r.status}] (p${r.priority}) ${r.title}`).join("\n");
}

export async function handleMessage(msg: IncomingMessage): Promise<HandledMessage> {
  // Persist the inbound user turn first.
  const userTurnId = logTurn({
    channel: msg.channel,
    chatId: msg.chatId,
    agentId: null,
    role: "user",
    content: msg.text,
  });

  let agentId = "main";
  try {
    agentId = await resolveAgent(msg);
    const agent = loadAgent(agentId);

    // Build Tier 3 memory context and capture what we offered for the feedback loop.
    const offered = await retrieve(msg.text, agentId);
    const memoryBlock = await memoryContextBlock(msg.text, agentId);

    const result = await spawnAgent({
      agent,
      userMessage: msg.text,
      memoryBlock,
      missionSummary: missionSummary(agentId),
    });

    if (!result.ok) {
      return { agentId, ok: false, text: `⚠️ ${agent.displayName} couldn't respond: ${result.error}` };
    }

    // Exfiltration guard before anything leaves the building.
    const guarded = guardOrNotice(result.text, agentId);

    // Persist the assistant turn (store the real text even if blocked outbound).
    logTurn({
      channel: msg.channel,
      chatId: msg.chatId,
      agentId,
      role: "assistant",
      content: result.text,
      meta: { sourceTurn: userTurnId, blocked: !guarded.ok },
    });

    // Relevance feedback loop (fire-and-forget; don't block the reply).
    void relevanceFeedback({ offered, response: result.text });

    return { agentId, ok: guarded.ok, text: guarded.text };
  } catch (err) {
    if (err instanceof KillSwitchError) {
      audit({ actorType: "system", action: "kill_switch_refusal", target: err.switchName });
      return { agentId, ok: false, text: `🛑 ${err.message}` };
    }
    const message = (err as Error).message ?? String(err);
    return { agentId, ok: false, text: `⚠️ Orchestrator error: ${message}` };
  }
}
