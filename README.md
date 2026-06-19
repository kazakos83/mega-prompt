```
██╗  ██╗██╗██╗   ██╗███████╗    ███╗   ███╗██╗███╗   ██╗██████╗
██║  ██║██║██║   ██║██╔════╝    ████╗ ████║██║████╗  ██║██╔══██╗
███████║██║██║   ██║█████╗      ██╔████╔██║██║██╔██╗ ██║██║  ██║
██╔══██║██║╚██╗ ██╔╝██╔══╝      ██║╚██╔╝██║██║██║╚██╗██║██║  ██║
██║  ██║██║ ╚████╔╝ ███████╗    ██║ ╚═╝ ██║██║██║ ╚████║██████╔╝
╚═╝  ╚═╝╚═╝  ╚═══╝  ╚══════╝    ╚═╝     ╚═╝╚═╝╚═╝  ╚═══╝╚═════╝
                                                              v3
```

# ClaudeClaw V3

A personal AI agentic operating system that runs on your own computer. You text
your phone, your local machine wakes up an agent, the agent uses your skills and
memory to do the work, and the result comes back to your phone. The phone is a
remote control; the brain is your existing Claude Code subscription.

The **Hive Mind** is the shared memory state across your agents, with three views
(list, 2D graph, 3D brain) that let you watch the whole team work in real time.

## This build's configuration

| Area | Choice |
|------|--------|
| Channels | Telegram (+ web dashboard) |
| Agents | Main, Comms, Content, Ops, Research |
| Voice | Full — inbound transcription, outbound replies, voice war room |
| Memory | Tier 3 — keyword + embeddings + salience, with feedback loop |
| War room | Text (`/standup`, `/discuss`) + voice |
| Safety | Kill switches + audit log + exfiltration guard |

## Quick start

**One-line install** (clones the repo, installs Node + voice deps, runs the wizard):

```bash
curl -fsSL https://raw.githubusercontent.com/kazakos83/mega-prompt/main/install.sh | bash
```

Already cloned? Just run `./install.sh`. Then:

```bash
npm start              # boot the orchestrator
npm run dashboard      # (separate terminal) serve the Hive Mind dashboard UI
```

Or do it by hand:

```bash
npm install            # install dependencies (needs Node 20+)
npm run setup          # interactive wizard: collects keys, writes .env, migrates
npm start              # boot the orchestrator
```

Then text your Telegram bot: **"What's the current time?"**

## Architecture in one breath

Five processes, one database. The **orchestrator** (`npm start`) is the main
process; each **agent** runs as a short-lived `claude` CLI subprocess; the
**dashboard** is a separate web server; the **voice war room** is a separate
Python runtime. They coordinate purely through `store/claudeclaw.db` (SQLite in
WAL mode, 5s busy timeout). No message bus, no Redis, no IPC.

- **Agent = folder.** `agents/<id>/agent.yaml` + `CLAUDE.md`. Copy, rename, edit.
- **Skill = folder.** `skills/<id>/SKILL.md`, auto-discovered at boot.
- **Kill switches** live in `.env` and hot-reload in ~2 seconds.
- **Migrations** are numbered SQL files in `migrations/`, idempotent, run on boot.

## Project layout

```
agents/        five agents + _template
skills/        timezone, warroom, voice, memory (auto-discovered)
src/           orchestrator, bot, agent executor, memory, war room, voice, ...
scripts/       setup.ts, migrate.ts
migrations/    001_init.sql
voice_warroom/ real-time voice war room runtime (Python/aiohttp)
store/         SQLite db (created on first run; gitignored)
install.sh     one-line installer
```

## Safety

- **Six kill switches** gate every dangerous boundary. Flip one in `.env` and the
  system refuses there within ~2s.
- **Audit log** records every state-changing action (90-day retention).
- **Exfiltration guard** scans every outgoing message and blocks API-key
  patterns before they leave.

## Cost warning ⚠️

The main cost is API tokens. **A scheduled task that fires every minute spawns an
agent every minute.** Voice is significantly more expensive than text. You are
responsible for monitoring spend — watch the scheduler and the voice features.

## Smoke test

1. Text Main: "What's the current time?" → uses the timezone skill.
2. `/standup` in the war room → every agent reports.
3. Trigger a scheduled task → it runs and appears in the audit log.
4. Set `LLM_SPAWN_ENABLED=false`, send a message → it refuses. Flip back.
5. Open the dashboard → all tabs render and show data.
