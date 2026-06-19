#!/usr/bin/env python3
"""ClaudeClaw V3 — voice war room runtime.

A separate real-time process that bridges a browser audio room to the agents.
This is the "most fragile" component by design: it does real-time audio over a
WebSocket. It is intentionally a *lightweight* bridge (aiohttp + the same
"spawn the claude CLI per agent" pattern the TypeScript orchestrator uses) so it
runs with two small Python deps instead of a full Pipecat install. Swap in
Pipecat later if you want barge-in, VAD, and streaming TTS.

Coordination follows the project's golden rule: five processes, one database.
This runtime reads the agent roster from store/claudeclaw.db and writes its
turns back to warroom_transcript, exactly like src/warroom.ts. There is no bus.

Launched by src/voice.ts (startVoiceWarroom) or directly:

    python3 voice_warroom/runtime.py --port 8788
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import sqlite3
import subprocess
import sys
import uuid
from pathlib import Path

try:
    import aiohttp
    from aiohttp import web
    from dotenv import load_dotenv
except ImportError as exc:  # pragma: no cover - friendly message on missing deps
    sys.stderr.write(
        "Missing Python deps for the voice war room. Install them with:\n"
        "  pip install -r voice_warroom/requirements.txt\n"
        f"(import error: {exc})\n"
    )
    sys.exit(1)

ROOT = Path(__file__).resolve().parent.parent
load_dotenv(ROOT / ".env")


# --------------------------------------------------------------------------- #
# Config + kill switch (read fresh so flips propagate, like kill-switches.ts)
# --------------------------------------------------------------------------- #
def env(key: str, default: str = "") -> str:
    return os.environ.get(key, default)


def kill_switch_on(name: str) -> bool:
    """Re-read .env for a single boolean so a flip propagates in ~seconds."""
    env_path = ROOT / ".env"
    if not env_path.exists():
        return os.environ.get(name, "true").lower() == "true"
    for line in env_path.read_text().splitlines():
        line = line.strip()
        if line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        if k.strip() == name:
            return v.split("#", 1)[0].strip().lower() == "true"
    return True


DB_PATH = ROOT / env("DATABASE_PATH", "store/claudeclaw.db")
CLAUDE_CLI = env("CLAUDE_CLI_PATH", "claude")
GROQ_KEY = env("GROQ_API_KEY")
GROQ_MODEL = env("GROQ_WHISPER_MODEL", "whisper-large-v3")
TTS_PROVIDER = env("VOICE_TTS_PROVIDER", "elevenlabs")
ELEVEN_KEY = env("ELEVENLABS_API_KEY")
ELEVEN_VOICE = env("ELEVENLABS_VOICE_ID", "21m00Tcm4TlvDq8ikWAM")
CARTESIA_KEY = env("CARTESIA_API_KEY")
CARTESIA_VOICE = env("CARTESIA_VOICE_ID")
ROOM_AGENTS = [a for a in env("WARROOM_AGENTS", "main").split(",") if a.strip()]
CONSOLIDATOR = env("WARROOM_CONSOLIDATOR", "main")
WATCHDOG_S = int(env("WARROOM_WATCHDOG_SECONDS", "300"))


# --------------------------------------------------------------------------- #
# Database: read the roster, persist transcript turns
# --------------------------------------------------------------------------- #
def db() -> sqlite3.Connection:
    conn = sqlite3.connect(DB_PATH)
    conn.execute("PRAGMA journal_mode = WAL")
    conn.execute("PRAGMA busy_timeout = 5000")
    conn.row_factory = sqlite3.Row
    return conn


def load_agent(agent_id: str) -> dict:
    conn = db()
    try:
        row = conn.execute(
            "SELECT id, display_name, model, folder FROM agents WHERE id = ?",
            (agent_id,),
        ).fetchone()
    finally:
        conn.close()
    if not row:
        raise ValueError(f'Agent "{agent_id}" not found in registry')
    folder = ROOT / row["folder"]
    persona = (folder / "CLAUDE.md").read_text() if (folder / "CLAUDE.md").exists() else ""
    return {"id": row["id"], "display_name": row["display_name"], "model": row["model"],
            "folder": str(folder), "persona": persona}


def persist_turn(meeting_id: str, kind: str, source_turn_id: str, agent_id: str, content: str) -> None:
    conn = db()
    try:
        conn.execute(
            "INSERT INTO warroom_transcript (meeting_id, kind, source_turn_id, agent_id, content) "
            "VALUES (?, ?, ?, ?, ?)",
            (meeting_id, kind, source_turn_id, agent_id, content),
        )
        conn.commit()
    finally:
        conn.close()


# --------------------------------------------------------------------------- #
# Agent spawn: same headless claude-CLI invocation as src/agent.ts
# --------------------------------------------------------------------------- #
async def spawn_agent(agent: dict, message: str) -> str:
    if not kill_switch_on("LLM_SPAWN_ENABLED"):
        return "(LLM_SPAWN_ENABLED is false; cannot spawn agent.)"
    args = [
        CLAUDE_CLI, "--print", "--model", agent["model"],
        "--append-system-prompt", agent["persona"],
        # Voice war room is default-deny on side effects.
        "--allowedTools", "Read",
    ]
    proc = await asyncio.create_subprocess_exec(
        *args, cwd=agent["folder"],
        stdin=asyncio.subprocess.PIPE,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
    )
    out, err = await proc.communicate(message.encode())
    if proc.returncode != 0:
        return f"(couldn't respond: {err.decode().strip() or 'exit ' + str(proc.returncode)})"
    return out.decode().strip()


# --------------------------------------------------------------------------- #
# Voice IO: Groq Whisper inbound, ElevenLabs/Cartesia outbound
# --------------------------------------------------------------------------- #
async def transcribe(session: aiohttp.ClientSession, audio: bytes) -> str:
    if not GROQ_KEY:
        raise RuntimeError("GROQ_API_KEY is required for voice transcription.")
    form = aiohttp.FormData()
    form.add_field("file", audio, filename="utterance.webm", content_type="audio/webm")
    form.add_field("model", GROQ_MODEL)
    async with session.post(
        "https://api.groq.com/openai/v1/audio/transcriptions",
        headers={"Authorization": f"Bearer {GROQ_KEY}"},
        data=form,
    ) as resp:
        resp.raise_for_status()
        return (await resp.json())["text"]


async def synthesize(session: aiohttp.ClientSession, text: str) -> bytes:
    if TTS_PROVIDER == "cartesia":
        if not CARTESIA_KEY:
            raise RuntimeError("CARTESIA_API_KEY is required.")
        async with session.post(
            "https://api.cartesia.ai/tts/bytes",
            headers={"X-API-Key": CARTESIA_KEY, "Cartesia-Version": "2024-06-10",
                     "Content-Type": "application/json"},
            json={"model_id": "sonic-english", "transcript": text,
                  "voice": {"mode": "id", "id": CARTESIA_VOICE},
                  "output_format": {"container": "mp3", "sample_rate": 44100, "encoding": "mp3"}},
        ) as resp:
            resp.raise_for_status()
            return await resp.read()
    if not ELEVEN_KEY:
        raise RuntimeError("ELEVENLABS_API_KEY is required.")
    async with session.post(
        f"https://api.elevenlabs.io/v1/text-to-speech/{ELEVEN_VOICE}",
        headers={"xi-api-key": ELEVEN_KEY, "Content-Type": "application/json"},
        json={"text": text, "model_id": "eleven_turbo_v2_5"},
    ) as resp:
        resp.raise_for_status()
        return await resp.read()


# --------------------------------------------------------------------------- #
# War room round: fan out to every agent, then consolidate (mirrors warroom.ts)
# --------------------------------------------------------------------------- #
async def run_discussion(session: aiohttp.ClientSession, question: str, ws: web.WebSocketResponse) -> None:
    meeting_id = str(uuid.uuid4())
    source_turn = str(uuid.uuid4())
    deadline = asyncio.get_event_loop().time() + WATCHDOG_S
    takes: list[tuple[str, str]] = []

    for agent_id in ROOM_AGENTS:
        if asyncio.get_event_loop().time() > deadline:
            await ws.send_json({"type": "system", "text": f"Watchdog hit ({WATCHDOG_S}s); meeting abandoned."})
            break
        agent = load_agent(agent_id)
        prompt = (
            f"The user just asked: {question}. From your perspective and based on "
            f"what you have access to, give your take in 3-5 sentences."
        )
        text = await spawn_agent(agent, prompt)
        persist_turn(meeting_id, "discuss", source_turn, agent_id, text)
        takes.append((agent_id, text))
        await ws.send_json({"type": "agent", "agent": agent["display_name"], "text": text})
        try:
            audio = await synthesize(session, text)
            await ws.send_bytes(audio)
        except Exception as exc:  # TTS is best-effort; text already delivered
            await ws.send_json({"type": "system", "text": f"(tts failed for {agent_id}: {exc})"})

    # Consolidator synthesizes a single recommendation.
    consolidator = load_agent(CONSOLIDATOR)
    transcript = "\n\n".join(f"{a}: {t}" for a, t in takes)
    summary = await spawn_agent(
        consolidator,
        f"The user asked: {question}\n\nHere is what each agent said:\n\n{transcript}\n\n"
        f"Based on the above, what's the recommendation? Be decisive and concise.",
    )
    persist_turn(meeting_id, "consolidation", str(uuid.uuid4()), CONSOLIDATOR, summary)
    await ws.send_json({"type": "consolidation", "agent": consolidator["display_name"], "text": summary})
    try:
        await ws.send_bytes(await synthesize(session, summary))
    except Exception:
        pass


# --------------------------------------------------------------------------- #
# HTTP / WebSocket server
# --------------------------------------------------------------------------- #
async def ws_handler(request: web.Request) -> web.WebSocketResponse:
    if not kill_switch_on("WARROOM_VOICE_ENABLED"):
        return web.Response(status=403, text="WARROOM_VOICE_ENABLED is false.")

    ws = web.WebSocketResponse(max_msg_size=16 * 1024 * 1024)
    await ws.prepare(request)
    audio_buf = bytearray()
    session: aiohttp.ClientSession = request.app["session"]
    await ws.send_json({"type": "system", "text": f"Voice war room ready. Agents: {', '.join(ROOM_AGENTS)}"})

    async for msg in ws:
        if msg.type == aiohttp.WSMsgType.BINARY:
            audio_buf.extend(msg.data)  # browser streams audio chunks
        elif msg.type == aiohttp.WSMsgType.TEXT:
            signal = json.loads(msg.data)
            if signal.get("type") == "end_utterance":
                try:
                    question = (signal.get("text") or "").strip()
                    if not question and audio_buf:
                        question = await transcribe(session, bytes(audio_buf))
                        await ws.send_json({"type": "heard", "text": question})
                    audio_buf.clear()
                    if question:
                        await run_discussion(session, question, ws)
                except Exception as exc:
                    await ws.send_json({"type": "error", "text": str(exc)})
            elif signal.get("type") == "ping":
                await ws.send_json({"type": "pong"})
        elif msg.type == aiohttp.WSMsgType.ERROR:
            break

    return ws


CLIENT_HTML = """<!doctype html><html><head><meta charset=utf-8>
<title>ClaudeClaw Voice War Room</title>
<style>body{font:15px system-ui;margin:2rem;max-width:48rem}#log p{margin:.4rem 0}
button{font-size:1rem;padding:.5rem 1rem}</style></head><body>
<h1>Voice War Room</h1>
<p>Hold to talk, release to send. Agents reply in text and voice.</p>
<button id=talk>Hold to talk</button>
<div id=log></div>
<script>
const log=(s)=>{const p=document.createElement('p');p.textContent=s;document.getElementById('log').append(p)};
const ws=new WebSocket(`ws://${location.host}/ws`);
ws.binaryType='arraybuffer';
ws.onmessage=(e)=>{ if(e.data instanceof ArrayBuffer){const a=new Audio(URL.createObjectURL(new Blob([e.data])));a.play();}
  else{const m=JSON.parse(e.data);log(`${m.agent?m.agent+': ':''}${m.text}`);}};
let rec,chunks=[];
const btn=document.getElementById('talk');
btn.onmousedown=async()=>{const s=await navigator.mediaDevices.getUserMedia({audio:true});
  rec=new MediaRecorder(s);chunks=[];rec.ondataavailable=(e)=>{chunks.push(e.data);e.data.arrayBuffer().then(b=>ws.send(b))};
  rec.start(250);log('… listening')};
btn.onmouseup=()=>{rec&&rec.stop();ws.send(JSON.stringify({type:'end_utterance'}))};
</script></body></html>"""


async def index(_request: web.Request) -> web.Response:
    return web.Response(text=CLIENT_HTML, content_type="text/html")


async def on_startup(app: web.Application) -> None:
    app["session"] = aiohttp.ClientSession()


async def on_cleanup(app: web.Application) -> None:
    await app["session"].close()


def main() -> None:
    parser = argparse.ArgumentParser(description="ClaudeClaw voice war room runtime")
    parser.add_argument("--port", type=int, default=int(env("VOICE_WARROOM_PORT", "8788")))
    args = parser.parse_args()

    if not DB_PATH.exists():
        sys.stderr.write(f"Database not found at {DB_PATH}. Run `npm run migrate` first.\n")
        sys.exit(1)

    app = web.Application()
    app.router.add_get("/", index)
    app.router.add_get("/ws", ws_handler)
    app.on_startup.append(on_startup)
    app.on_cleanup.append(on_cleanup)
    print(f"[voice-warroom] listening on http://localhost:{args.port}  (open it in a browser)")
    web.run_app(app, host="0.0.0.0", port=args.port, print=None)


if __name__ == "__main__":
    main()
