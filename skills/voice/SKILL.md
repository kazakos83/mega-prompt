# Voice skill

Inbound voice-note transcription, outbound spoken replies, and the live voice
war room.

## When to use

Mostly handled by the bridge, not invoked directly by agents:

- Inbound: a user sends a Telegram voice note → the bridge transcribes it with
  Groq Whisper and routes the text like any other message.
- Outbound: an agent reply can be synthesized to speech via ElevenLabs or
  Cartesia and sent back as audio.
- Voice war room: a real-time browser room where the user talks to all agents
  at once, served by a separate Python (Pipecat) runtime.

## Rules

- Inbound transcription needs GROQ_API_KEY (free tier is generous).
- Outbound synthesis needs ELEVENLABS_API_KEY or CARTESIA_API_KEY depending on
  VOICE_TTS_PROVIDER.
- The voice war room is gated by WARROOM_VOICE_ENABLED and is the most fragile
  part of the system (real-time WebSocket plumbing). If it misbehaves, fall back
  to the text war room.

## Cost note

Voice is significantly more expensive than text, especially the war room.
Disable it when not actively using it.
