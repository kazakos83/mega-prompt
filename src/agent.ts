import { spawn } from "node:child_process";
import { config } from "./config.ts";
import { type AgentConfig } from "./agent-config.ts";
import { requireSwitch } from "./kill-switches.ts";
import { audit } from "./audit.ts";
import { hiveLog } from "./hive.ts";

// Agent execution. Each agent is invoked by spawning the claude CLI subprocess
// (per request, not persistent) with the agent's persona as additional system
// context, its tool allowlist (default-deny on side-effect tools), the user's
// message, a memory context block, and the agent's current mission queue
// summary. The response is captured and returned to the orchestrator.

export interface SpawnInput {
  agent: AgentConfig;
  userMessage: string;
  memoryBlock?: string; // from memory.ts, Tier-dependent
  missionSummary?: string; // current mission queue for this agent
  pinnedStatus?: string; // war room status notes
  toolsOverride?: string[]; // e.g. warroom_tools when running in the war room
}

export interface SpawnResult {
  text: string;
  ok: boolean;
  error?: string;
}

function buildSystemContext(input: SpawnInput): string {
  const parts: string[] = [input.agent.persona];
  if (input.missionSummary) parts.push(`# Your current mission queue\n${input.missionSummary}`);
  if (input.memoryBlock) parts.push(`# ${input.memoryBlock}`);
  if (input.pinnedStatus) parts.push(`# Pinned status notes\n${input.pinnedStatus}`);
  return parts.join("\n\n");
}

export function spawnAgent(input: SpawnInput): Promise<SpawnResult> {
  // Master kill switch: gate the entire spawn boundary.
  requireSwitch("LLM_SPAWN_ENABLED");

  const tools = input.toolsOverride ?? input.agent.tools;
  const systemContext = buildSystemContext(input);

  audit({
    actorType: "agent",
    actorId: input.agent.id,
    action: "spawn",
    target: input.agent.model,
    payload: { tools, msgLen: input.userMessage.length },
  });
  hiveLog({ agentId: input.agent.id, event: "spawned", summary: input.userMessage.slice(0, 80) });

  // Non-interactive headless invocation of the Claude Code CLI.
  //   --print            : print the final response and exit
  //   --model            : the agent's chosen model
  //   --append-system-prompt : inject the persona + memory + mission context
  //   --allowedTools     : the agent's allowlist (default-deny otherwise)
  const args = [
    "--print",
    "--model",
    input.agent.model,
    "--append-system-prompt",
    systemContext,
  ];
  if (tools.length) {
    args.push("--allowedTools", tools.join(","));
  }

  return new Promise<SpawnResult>((resolve) => {
    const child = spawn(config.claudeCliPath, args, {
      cwd: input.agent.folder, // agent runs rooted in its own folder
      stdio: ["pipe", "pipe", "pipe"],
      env: process.env,
    });

    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d.toString()));
    child.stderr.on("data", (d) => (stderr += d.toString()));

    child.on("error", (err) => {
      resolve({ text: "", ok: false, error: `Failed to spawn claude CLI: ${err.message}` });
    });

    child.on("close", (code) => {
      if (code === 0) {
        hiveLog({ agentId: input.agent.id, event: "responded", summary: stdout.slice(0, 80) });
        resolve({ text: stdout.trim(), ok: true });
      } else {
        resolve({
          text: stdout.trim(),
          ok: false,
          error: stderr.trim() || `claude CLI exited with code ${code}`,
        });
      }
    });

    // Feed the user's message on stdin.
    child.stdin.write(input.userMessage);
    child.stdin.end();
  });
}
