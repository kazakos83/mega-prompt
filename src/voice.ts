import { spawn } from "node:child_process";
import { config } from "./config.ts";
import { requireSwitch } from "./kill-switches.ts";

// Voice layer (full stack).
//   - Inbound: voice notes -> text via Groq Whisper (free at low volume).
//   - Outbound: agent reply text -> speech via ElevenLabs or Cartesia.
//   - Voice war room: a separate real-time runtime (Pipecat) launched on demand.
// Network calls use fetch; no SDK dependency for the HTTP providers.

// --- inbound transcription --------------------------------------------------

export async function transcribe(audio: Buffer, filename = "note.ogg"): Promise<string> {
  if (!config.voice.groqKey) throw new Error("GROQ_API_KEY is required for voice transcription.");
  const form = new FormData();
  form.append("file", new Blob([new Uint8Array(audio)]), filename);
  form.append("model", config.voice.whisperModel);

  const res = await fetch("https://api.groq.com/openai/v1/audio/transcriptions", {
    method: "POST",
    headers: { Authorization: `Bearer ${config.voice.groqKey}` },
    body: form,
  });
  if (!res.ok) throw new Error(`Groq transcription failed: ${res.status} ${await res.text()}`);
  const json = (await res.json()) as { text: string };
  return json.text;
}

// --- outbound synthesis -----------------------------------------------------

export async function synthesize(text: string): Promise<Buffer> {
  if (config.voice.ttsProvider === "cartesia") return synthCartesia(text);
  return synthElevenLabs(text);
}

async function synthElevenLabs(text: string): Promise<Buffer> {
  if (!config.voice.elevenLabsKey) throw new Error("ELEVENLABS_API_KEY is required.");
  const voiceId = config.voice.elevenLabsVoiceId || "21m00Tcm4TlvDq8ikWAM";
  const res = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${voiceId}`, {
    method: "POST",
    headers: {
      "xi-api-key": config.voice.elevenLabsKey,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ text, model_id: "eleven_turbo_v2_5" }),
  });
  if (!res.ok) throw new Error(`ElevenLabs TTS failed: ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

async function synthCartesia(text: string): Promise<Buffer> {
  if (!config.voice.cartesiaKey) throw new Error("CARTESIA_API_KEY is required.");
  const res = await fetch("https://api.cartesia.ai/tts/bytes", {
    method: "POST",
    headers: {
      "X-API-Key": config.voice.cartesiaKey,
      "Cartesia-Version": "2024-06-10",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model_id: "sonic-english",
      transcript: text,
      voice: { mode: "id", id: config.voice.cartesiaVoiceId },
      output_format: { container: "mp3", sample_rate: 44100, encoding: "mp3" },
    }),
  });
  if (!res.ok) throw new Error(`Cartesia TTS failed: ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

// --- voice war room runtime -------------------------------------------------

// The voice war room is the most fragile component: a separate real-time
// process (Pipecat or similar) that bridges browser audio to the agents. We
// launch it on demand and gate it behind its own kill switch.
let voiceRoomProc: ReturnType<typeof spawn> | null = null;

export function startVoiceWarroom(): { ok: boolean; message: string } {
  requireSwitch("WARROOM_VOICE_ENABLED");
  if (voiceRoomProc) return { ok: true, message: "Voice war room already running." };

  try {
    voiceRoomProc = spawn(
      config.voice.warroomPython,
      ["voice_warroom/runtime.py", "--port", String(config.voice.warroomPort)],
      { stdio: "inherit", env: process.env },
    );
    voiceRoomProc.on("exit", () => (voiceRoomProc = null));
    return {
      ok: true,
      message: `Voice war room starting on port ${config.voice.warroomPort}. Open the dashboard to join.`,
    };
  } catch (err) {
    return { ok: false, message: `Failed to start voice war room: ${(err as Error).message}` };
  }
}

export function stopVoiceWarroom(): void {
  voiceRoomProc?.kill();
  voiceRoomProc = null;
}
