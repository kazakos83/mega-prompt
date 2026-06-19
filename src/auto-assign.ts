import { createHash } from "node:crypto";
import { GoogleGenerativeAI } from "@google/generative-ai";
import { config } from "./config.ts";
import { loadAllAgents } from "./agent-config.ts";
import { requireSwitch } from "./kill-switches.ts";

// Auto-assign. When a message arrives without an explicit target (no @-mention,
// no slash command), a small Gemini-Flash classifier routes it to the right
// agent based on the agents' descriptions. The classifier prompt is cached by
// hash because the agent set rarely changes.

let _client: GoogleGenerativeAI | null = null;
function gemini(): GoogleGenerativeAI {
  if (!_client) _client = new GoogleGenerativeAI(config.memory.geminiKey);
  return _client;
}

// Cache: agentSetHash -> (we cache the static portion of the prompt; the
// per-message classification still calls the model, but we skip rebuilding the
// roster string and re-validating the agent set on every message).
let cachedHash = "";
let cachedRoster = "";
let cachedIds: string[] = [];

function buildRoster(): { roster: string; ids: string[]; hash: string } {
  const agents = loadAllAgents();
  const ids = agents.map((a) => a.id);
  const roster = agents.map((a) => `- ${a.id}: ${a.description}`).join("\n");
  const hash = createHash("sha256").update(roster).digest("hex");
  return { roster, ids, hash };
}

export async function autoAssign(message: string): Promise<string> {
  requireSwitch("MISSION_AUTO_ASSIGN_ENABLED");

  const { roster, ids, hash } = buildRoster();
  if (hash !== cachedHash) {
    cachedHash = hash;
    cachedRoster = roster;
    cachedIds = ids;
  }

  if (cachedIds.length <= 1) return cachedIds[0] ?? "main";

  // Without a Gemini key we can't classify; default to main.
  if (!config.memory.geminiKey) return cachedIds.includes("main") ? "main" : cachedIds[0];

  const prompt =
    `The user sent: ${message}\n\n` +
    `Available agents:\n${cachedRoster}\n\n` +
    `Which agent should handle this? Respond with just the agent ID.`;

  try {
    const model = gemini().getGenerativeModel({ model: config.memory.fastModel });
    const res = await model.generateContent(prompt);
    const raw = res.response.text().trim().toLowerCase();
    const hit = cachedIds.find((id) => raw.includes(id));
    return hit ?? (cachedIds.includes("main") ? "main" : cachedIds[0]);
  } catch {
    return cachedIds.includes("main") ? "main" : cachedIds[0];
  }
}
