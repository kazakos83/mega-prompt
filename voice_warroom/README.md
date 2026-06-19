# Voice war room runtime

A separate real-time process that bridges a browser audio room to your agents.
It is the most fragile component in ClaudeClaw (real-time audio over a
WebSocket), so it's kept as a small, self-contained aiohttp bridge rather than a
full Pipecat install.

It follows the project's golden rule — **five processes, one database**. It reads
the agent roster from `store/claudeclaw.db` and writes its turns back to
`warroom_transcript`, exactly like `src/warroom.ts`. There is no bus between it
and the orchestrator.

## Run it

The TypeScript orchestrator launches this on demand (`startVoiceWarroom` in
`src/voice.ts`), but you can also run it directly:

```bash
# one-time: create an isolated venv and install the two deps
python3 -m venv voice_warroom/.venv
voice_warroom/.venv/bin/pip install -r voice_warroom/requirements.txt

# run it (point VOICE_WARROOM_PYTHON at the venv so the orchestrator uses it too)
voice_warroom/.venv/bin/python voice_warroom/runtime.py --port 8788
```

Then open `http://localhost:8788` in a browser, hold the button to talk, release
to send. Each agent replies in text and synthesized voice, then the consolidator
gives the recommendation.

The one-line installer (`./install.sh`) does the venv + deps step for you and
writes `VOICE_WARROOM_PYTHON` into `.env`.

## Requirements

- `GROQ_API_KEY` — inbound transcription
- `ELEVENLABS_API_KEY` or `CARTESIA_API_KEY` — outbound speech (per
  `VOICE_TTS_PROVIDER`)
- `WARROOM_VOICE_ENABLED=true` — the kill switch is re-read on every connection,
  so flipping it off refuses new sessions within seconds.

## Cost note

Voice is significantly more expensive than text, and the war room fans out to
every agent. Keep `WARROOM_VOICE_ENABLED=false` when you're not actively using
it.
