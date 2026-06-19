import { readFileSync, readdirSync, existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import { config } from "./config.ts";
import { getDb } from "./db.ts";

// An agent is a folder. agent.yaml is metadata; CLAUDE.md is the first-person
// persona injected as additional system context. Copy a folder, edit two
// files, you have a new agent.

export interface AgentConfig {
  id: string; // folder name
  folder: string;
  displayName: string;
  description: string; // used by the auto-assign classifier
  model: string;
  tools: string[]; // tool allowlist; default-deny on side-effect tools
  warroomTools?: string[]; // extra tools permitted only inside the war room
  persona: string; // contents of CLAUDE.md
}

const AGENTS_DIR = "agents";

function loadOne(id: string): AgentConfig | null {
  const folder = join(AGENTS_DIR, id);
  const yamlPath = join(folder, "agent.yaml");
  const claudePath = join(folder, "CLAUDE.md");
  if (!existsSync(yamlPath) || !existsSync(claudePath)) return null;

  const meta = parseYaml(readFileSync(yamlPath, "utf8")) ?? {};
  const persona = readFileSync(claudePath, "utf8");

  return {
    id,
    folder,
    displayName: meta.display_name ?? id,
    description: meta.description ?? "",
    model: meta.model ?? config.defaultModel,
    tools: Array.isArray(meta.tools) ? meta.tools : [],
    warroomTools: Array.isArray(meta.warroom_tools) ? meta.warroom_tools : undefined,
    persona,
  };
}

export function loadAgent(id: string): AgentConfig {
  const agent = loadOne(id);
  if (!agent) throw new Error(`Agent "${id}" not found or missing agent.yaml/CLAUDE.md`);
  return agent;
}

export function loadAllAgents(): AgentConfig[] {
  if (!existsSync(AGENTS_DIR)) return [];
  return readdirSync(AGENTS_DIR)
    .filter((name) => {
      if (name.startsWith("_")) return false; // _template is not a real agent
      try {
        return statSync(join(AGENTS_DIR, name)).isDirectory();
      } catch {
        return false;
      }
    })
    .map(loadOne)
    .filter((a): a is AgentConfig => a !== null);
}

// Mirror the folder-based agents into the agents registry table so the
// dashboard, suggestions job, and foreign keys have a row to reference. Run on
// boot; the folders are the source of truth, the table is a projection.
export function syncAgentsToDb(): void {
  const db = getDb();
  const upsert = db.prepare(
    `INSERT INTO agents (id, display_name, description, model, folder, enabled, updated_at)
     VALUES (@id, @display_name, @description, @model, @folder, 1, datetime('now'))
     ON CONFLICT(id) DO UPDATE SET
       display_name = excluded.display_name,
       description  = excluded.description,
       model        = excluded.model,
       folder       = excluded.folder,
       updated_at   = datetime('now')`,
  );
  const tx = db.transaction((agents: AgentConfig[]) => {
    for (const a of agents) {
      upsert.run({
        id: a.id,
        display_name: a.displayName,
        description: a.description,
        model: a.model,
        folder: a.folder,
      });
    }
  });
  tx(loadAllAgents());
}
