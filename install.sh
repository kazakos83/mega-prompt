#!/usr/bin/env bash
# ============================================================================
# ClaudeClaw V3 — one-line installer
# ----------------------------------------------------------------------------
# Single-line use (from anywhere):
#   curl -fsSL https://raw.githubusercontent.com/kazakos83/mega-prompt/main/install.sh | bash
#
# Or, if you've already cloned the repo:
#   ./install.sh
#
# What it does:
#   1. Verifies Node 20+
#   2. Clones the repo if you ran it via curl (no package.json in cwd)
#   3. npm install
#   4. Sets up the voice war room Python venv + deps (if python3 is present)
#      and records VOICE_WARROOM_PYTHON for the orchestrator
#   5. Hands you to the interactive setup wizard (npm run setup)
#
# Pass --no-setup to stop before the wizard (e.g. for CI / unattended installs).
# ============================================================================
set -euo pipefail

REPO_URL="${CLAUDECLAW_REPO_URL:-https://github.com/kazakos83/mega-prompt.git}"
RUN_SETUP=1
[ "${1:-}" = "--no-setup" ] && RUN_SETUP=0

say()  { printf '\033[1;36m▸ %s\033[0m\n' "$*"; }
ok()   { printf '\033[1;32m✓ %s\033[0m\n' "$*"; }
warn() { printf '\033[1;33m! %s\033[0m\n' "$*"; }
die()  { printf '\033[1;31m✗ %s\033[0m\n' "$*" >&2; exit 1; }

# --- 1. Node 20+ ------------------------------------------------------------
command -v node >/dev/null 2>&1 || die "Node.js not found. Install Node 20+ first: https://nodejs.org"
NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
[ "$NODE_MAJOR" -ge 20 ] || die "Node $(node -v) found; ClaudeClaw needs Node 20+."
ok "Node $(node -v)"

# --- 2. Clone if needed (curl | bash path) ----------------------------------
if [ ! -f package.json ]; then
  command -v git >/dev/null 2>&1 || die "git not found and no package.json in cwd."
  say "Cloning ClaudeClaw into ./mega-prompt"
  git clone --depth 1 "$REPO_URL" mega-prompt
  cd mega-prompt
fi
ok "In project: $(pwd)"

# --- 3. Node dependencies ---------------------------------------------------
say "Installing Node dependencies (npm install)"
npm install
ok "Node dependencies installed"

# --- 4. Voice war room Python runtime --------------------------------------
if command -v python3 >/dev/null 2>&1; then
  say "Setting up voice war room (Python venv + deps)"
  python3 -m venv voice_warroom/.venv
  voice_warroom/.venv/bin/pip install --quiet --upgrade pip
  voice_warroom/.venv/bin/pip install --quiet -r voice_warroom/requirements.txt
  VENV_PY="$(pwd)/voice_warroom/.venv/bin/python"
  ok "Voice runtime ready"
  # Record the venv interpreter so the orchestrator launches the right python.
  if [ -f .env ] && grep -q '^VOICE_WARROOM_PYTHON=' .env; then
    # sed -i differs between GNU and BSD; handle both.
    sed -i.bak "s|^VOICE_WARROOM_PYTHON=.*|VOICE_WARROOM_PYTHON=$VENV_PY|" .env && rm -f .env.bak
    ok "Pointed VOICE_WARROOM_PYTHON at the venv in .env"
  else
    warn "Set VOICE_WARROOM_PYTHON=$VENV_PY in .env after the wizard runs."
  fi
else
  warn "python3 not found — skipping voice war room setup. Install Python 3.10+"
  warn "and re-run, or the voice war room won't start (text war room still works)."
fi

# --- 5. Setup wizard --------------------------------------------------------
if [ "$RUN_SETUP" -eq 1 ]; then
  say "Launching the setup wizard"
  npm run setup
else
  warn "Skipping wizard (--no-setup). Run 'npm run setup' when ready."
fi

ok "Install complete."
echo
echo "Next:"
echo "  npm start            # boot the orchestrator"
echo "  npm run dashboard    # (separate terminal) the Hive Mind dashboard"
echo "Then text your Telegram bot:  What's the current time?"
