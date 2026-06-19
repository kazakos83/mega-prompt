import "dotenv/config";

// Centralized typed access to environment configuration. Kill switches are
// handled separately in kill-switches.ts because they hot-reload; everything
// here is read once at boot.

function str(key: string, fallback = ""): string {
  return process.env[key] ?? fallback;
}
function num(key: string, fallback: number): number {
  const v = process.env[key];
  if (v === undefined || v === "") return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}
function bool(key: string, fallback: boolean): boolean {
  const v = process.env[key];
  if (v === undefined) return fallback;
  return v.trim().toLowerCase() === "true";
}
function list(key: string): string[] {
  return str(key)
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

export const config = {
  databasePath: str("DATABASE_PATH", "store/claudeclaw.db"),
  httpPort: num("ORCHESTRATOR_HTTP_PORT", 8787),
  defaultModel: str("DEFAULT_MODEL", "claude-sonnet-4-6"),
  claudeCliPath: str("CLAUDE_CLI_PATH", "claude"),

  telegram: {
    token: str("TELEGRAM_BOT_TOKEN"),
    perAgentTokens: {
      main: str("TELEGRAM_BOT_TOKEN_MAIN"),
      comms: str("TELEGRAM_BOT_TOKEN_COMMS"),
      content: str("TELEGRAM_BOT_TOKEN_CONTENT"),
      ops: str("TELEGRAM_BOT_TOKEN_OPS"),
      research: str("TELEGRAM_BOT_TOKEN_RESEARCH"),
    } as Record<string, string>,
    allowedUserIds: list("TELEGRAM_ALLOWED_USER_IDS"),
  },

  memory: {
    tier: 3 as 1 | 2 | 3,
    geminiKey: str("GEMINI_API_KEY"),
    fastModel: str("GEMINI_FAST_MODEL", "gemini-1.5-flash"),
    embedModel: str("GEMINI_EMBED_MODEL", "text-embedding-004"),
    consolidationIntervalMin: num("MEMORY_CONSOLIDATION_INTERVAL_MIN", 30),
    historyDepth: num("CONVERSATION_HISTORY_DEPTH", 10),
  },

  voice: {
    enabled: true,
    groqKey: str("GROQ_API_KEY"),
    whisperModel: str("GROQ_WHISPER_MODEL", "whisper-large-v3"),
    ttsProvider: str("VOICE_TTS_PROVIDER", "elevenlabs"),
    elevenLabsKey: str("ELEVENLABS_API_KEY"),
    elevenLabsVoiceId: str("ELEVENLABS_VOICE_ID"),
    cartesiaKey: str("CARTESIA_API_KEY"),
    cartesiaVoiceId: str("CARTESIA_VOICE_ID"),
    warroomPort: num("VOICE_WARROOM_PORT", 8788),
    warroomPython: str("VOICE_WARROOM_PYTHON", "python3"),
  },

  warroom: {
    agents: list("WARROOM_AGENTS"),
    consolidator: str("WARROOM_CONSOLIDATOR", "main"),
    watchdogSeconds: num("WARROOM_WATCHDOG_SECONDS", 300),
  },

  safety: {
    auditRetentionDays: num("AUDIT_LOG_RETENTION_DAYS", 90),
    exfilGuardEnabled: bool("EXFIL_GUARD_ENABLED", true),
  },

  suggestions: {
    enabled: bool("SUGGESTIONS_ENABLED", true),
    intervalHours: num("SUGGESTIONS_INTERVAL_HOURS", 24),
  },
} as const;

export type Config = typeof config;
