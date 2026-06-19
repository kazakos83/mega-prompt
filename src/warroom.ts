import { randomUUID } from "node:crypto";
import { getDb } from "./db.ts";
import { config } from "./config.ts";
import { loadAgent } from "./agent-config.ts";
import { spawnAgent } from "./agent.ts";
import { requireSwitch } from "./kill-switches.ts";
import { hiveLog } from "./hive.ts";

// The war room is the multi-agent council. It intercepts messages starting with
// "/". Agents run sequentially; responses stream back as they complete and are
// marked with the same source_turn_id so a round persists atomically. The war
// room respects per-agent tool allowlists, default-deny on side effects unless
// an agent declares warroom_tools in its yaml.

export type WarroomEmit = (agentId: string, text: string) => void | Promise<void>;

function persist(opts: {
  meetingId: string;
  kind: string;
  sourceTurnId: string;
  agentId: string;
  content: string;
}): void {
  getDb()
    .prepare(
      `INSERT INTO warroom_transcript (meeting_id, kind, source_turn_id, agent_id, content)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .run(opts.meetingId, opts.kind, opts.sourceTurnId, opts.agentId, opts.content);
}

function roomAgents(): string[] {
  return config.warroom.agents.length ? config.warroom.agents : ["main"];
}

// Run a prompt across every agent in the room, sequentially, emitting as we go.
async function runRound(
  kind: "standup" | "discuss",
  meetingId: string,
  promptFor: (agentId: string) => string,
  emit: WarroomEmit,
): Promise<Array<{ agentId: string; text: string }>> {
  const sourceTurnId = randomUUID();
  const results: Array<{ agentId: string; text: string }> = [];
  const deadline = Date.now() + config.warroom.watchdogSeconds * 1000;

  for (const agentId of roomAgents()) {
    if (Date.now() > deadline) {
      await emit("system", `⏱️ War room watchdog hit (${config.warroom.watchdogSeconds}s); meeting abandoned.`);
      break;
    }
    const agent = loadAgent(agentId);
    const result = await spawnAgent({
      agent,
      userMessage: promptFor(agentId),
      // Default-deny side effects in the war room unless the agent opts in.
      toolsOverride: agent.warroomTools ?? [],
    });
    const text = result.ok ? result.text : `(couldn't respond: ${result.error})`;
    persist({ meetingId, kind, sourceTurnId, agentId, content: text });
    hiveLog({ agentId, event: "warroom", summary: `${kind}: ${text.slice(0, 60)}` });
    results.push({ agentId, text });
    await emit(agentId, text);
  }
  return results;
}

export async function standup(emit: WarroomEmit): Promise<void> {
  requireSwitch("WARROOM_TEXT_ENABLED");
  const meetingId = randomUUID();
  await runRound(
    "standup",
    meetingId,
    () =>
      "Quick standup status. 2-3 sentences max. Cover: what you wrapped, " +
      "what's queued, any blockers.",
    emit,
  );
}

export async function discuss(question: string, emit: WarroomEmit): Promise<void> {
  requireSwitch("WARROOM_TEXT_ENABLED");
  const meetingId = randomUUID();

  const responses = await runRound(
    "discuss",
    meetingId,
    () =>
      `The user just asked: ${question}. From your perspective and based on ` +
      `what you have access to, give your take in 3-5 sentences.`,
    emit,
  );

  // Consolidator synthesizes a single recommendation from all takes.
  const consolidatorId = config.warroom.consolidator || "main";
  const consolidator = loadAgent(consolidatorId);
  const transcript = responses.map((r) => `${r.agentId}: ${r.text}`).join("\n\n");
  const result = await spawnAgent({
    agent: consolidator,
    userMessage:
      `The user asked: ${question}\n\n` +
      `Here is what each agent said:\n\n${transcript}\n\n` +
      `Based on the above, what's the recommendation? Be decisive and concise.`,
    toolsOverride: [],
  });
  const text = result.ok ? result.text : `(consolidation failed: ${result.error})`;
  persist({
    meetingId,
    kind: "consolidation",
    sourceTurnId: randomUUID(),
    agentId: consolidatorId,
    content: text,
  });
  await emit(`${consolidatorId} (consolidator)`, text);
}

// Entry point used by the bridge: returns true if the message was a war room
// command and was handled.
export async function maybeHandleWarroom(text: string, emit: WarroomEmit): Promise<boolean> {
  const trimmed = text.trim();
  if (trimmed === "/standup") {
    await standup(emit);
    return true;
  }
  if (trimmed.startsWith("/discuss")) {
    const question = trimmed.slice("/discuss".length).trim();
    if (!question) {
      await emit("system", "Usage: /discuss <question>");
      return true;
    }
    await discuss(question, emit);
    return true;
  }
  return false;
}
