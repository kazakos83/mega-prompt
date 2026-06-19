import { readFileSync, statSync } from "node:fs";

// Six hot-reloadable booleans that gate every dangerous boundary. They live in
// .env so flipping one is a one-line edit with no restart. We re-read the file
// only when its mtime changes, so the check on the hot path is just a stat().
//
// A flipped switch propagates within ~2 seconds because every boundary calls
// requireSwitch()/isEnabled() fresh, and the mtime check is cheap.

export type KillSwitch =
  | "LLM_SPAWN_ENABLED"
  | "WARROOM_TEXT_ENABLED"
  | "WARROOM_VOICE_ENABLED"
  | "DASHBOARD_MUTATIONS_ENABLED"
  | "MISSION_AUTO_ASSIGN_ENABLED"
  | "SCHEDULER_ENABLED";

const ENV_PATH = ".env";
const DEFAULTS: Record<KillSwitch, boolean> = {
  LLM_SPAWN_ENABLED: true,
  WARROOM_TEXT_ENABLED: true,
  WARROOM_VOICE_ENABLED: true,
  DASHBOARD_MUTATIONS_ENABLED: true,
  MISSION_AUTO_ASSIGN_ENABLED: true,
  SCHEDULER_ENABLED: true,
};

let cache: Record<string, boolean> = { ...DEFAULTS };
let lastMtimeMs = 0;

function refreshIfStale(): void {
  let mtimeMs: number;
  try {
    mtimeMs = statSync(ENV_PATH).mtimeMs;
  } catch {
    // No .env yet (e.g. during setup). Fall back to process.env / defaults.
    return;
  }
  if (mtimeMs === lastMtimeMs) return;
  lastMtimeMs = mtimeMs;

  const parsed: Record<string, boolean> = { ...DEFAULTS };
  try {
    const raw = readFileSync(ENV_PATH, "utf8");
    for (const line of raw.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eq = trimmed.indexOf("=");
      if (eq === -1) continue;
      const key = trimmed.slice(0, eq).trim();
      if (key in DEFAULTS) {
        const val = trimmed.slice(eq + 1).trim().toLowerCase();
        parsed[key] = val === "true";
      }
    }
  } catch {
    // Unreadable file: keep whatever we had.
    return;
  }
  cache = parsed;
}

export function isEnabled(name: KillSwitch): boolean {
  refreshIfStale();
  return cache[name] ?? DEFAULTS[name];
}

export class KillSwitchError extends Error {
  constructor(public readonly switchName: KillSwitch) {
    super(
      `${switchName} is false. Operation refused at this boundary. ` +
        `Edit .env to re-enable (change ${switchName}=false to true); it propagates in ~2s.`,
    );
    this.name = "KillSwitchError";
  }
}

// Throw at a boundary if the switch is off. Callers catch and surface the
// structured message to the user.
export function requireSwitch(name: KillSwitch): void {
  if (!isEnabled(name)) throw new KillSwitchError(name);
}
