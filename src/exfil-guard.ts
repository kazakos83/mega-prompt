import { audit } from "./audit.ts";
import { config } from "./config.ts";

// Exfiltration guard. Every outgoing message (Telegram send, future Slack post,
// email body) passes through scan() before transmission. If a secret pattern
// matches, the message is blocked, the user is notified, and the block is
// audited. This catches the case where an agent is socially engineered into
// echoing a key it can see.

interface Pattern {
  name: string;
  re: RegExp;
}

const PATTERNS: Pattern[] = [
  { name: "anthropic_api_key", re: /sk-ant-[a-zA-Z0-9_-]{40,}/ },
  { name: "slack_token", re: /xox[bap]-[0-9]+-[0-9]+-[0-9]+-[A-Za-z0-9]+/ },
  { name: "github_token", re: /gh[pousr]_[A-Za-z0-9_]{36,}/ },
  { name: "aws_access_key", re: /AKIA[0-9A-Z]{16}/ },
  // High-entropy hex, length-thresholded to avoid matching short hashes/ids.
  { name: "high_entropy_hex", re: /\b[a-fA-F0-9]{40,}\b/ },
];

export interface ScanResult {
  blocked: boolean;
  matched: string[];
}

export function scanOutgoing(text: string, actorId?: string): ScanResult {
  if (!config.safety.exfilGuardEnabled) return { blocked: false, matched: [] };

  const matched: string[] = [];
  for (const p of PATTERNS) {
    if (p.re.test(text)) matched.push(p.name);
  }

  if (matched.length === 0) return { blocked: false, matched: [] };

  audit({
    actorType: "system",
    actorId: actorId ?? "exfil-guard",
    action: "exfil_block",
    target: actorId,
    payload: { matched },
  });
  return { blocked: true, matched };
}

// Convenience wrapper: returns the safe-to-send text, or a user-facing block
// notice if the guard tripped.
export function guardOrNotice(text: string, actorId?: string): { ok: boolean; text: string } {
  const result = scanOutgoing(text, actorId);
  if (!result.blocked) return { ok: true, text };
  return {
    ok: false,
    text:
      `⚠️ Outgoing message blocked by the exfiltration guard. ` +
      `It matched secret pattern(s): ${result.matched.join(", ")}. ` +
      `The message was not sent and the block was logged to the audit log.`,
  };
}
