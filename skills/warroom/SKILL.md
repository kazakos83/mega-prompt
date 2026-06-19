# War room skill

The multi-agent council. Lets the user convene every agent in the room at once
instead of messaging them one at a time.

## When to use

The bridge handles these as slash commands — agents don't invoke this skill
directly, but should understand the protocol:

- `/standup` — every agent gives a 2-3 sentence status: what they wrapped,
  what's queued, any blockers. Runs sequentially; replies stream back as each
  agent finishes.
- `/discuss <question>` — every agent gives a 3-5 sentence take from its own
  vantage point, then the consolidator (Main by default) synthesizes one
  recommendation.

## Rules

- The war room is default-deny on side effects. An agent can only use tools it
  declares under `warroom_tools:` in its agent.yaml. Most agents are read-only
  in here.
- A per-meeting watchdog (default 300s) abandons a meeting that runs too long;
  partial responses are still saved to warroom_transcript.
- Gated by the WARROOM_TEXT_ENABLED kill switch. Voice war room is gated
  separately by WARROOM_VOICE_ENABLED.
