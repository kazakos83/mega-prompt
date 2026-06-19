import { createInterface } from "node:readline/promises";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { stdin, stdout } from "node:process";
import { runMigrations, closeDb } from "../src/db.ts";

// The setup wizard. Re-runnable. Walks the user through:
//   1. Validating Node version
//   2. Reading .env.example, prompting for each value, writing .env
//   3. Running migrations
//   4. Getting a Telegram bot token from @BotFather
//   5. Printing service-install instructions (launchd/systemd)
//   6. A boot check reminder
//
// It NEVER overwrites an existing .env without explicit confirmation.

const rl = createInterface({ input: stdin, output: stdout });
const ask = (q: string) => rl.question(q);

function parseEnvExample(): Array<{ key: string; comment: string; def: string }> {
  const raw = readFileSync(".env.example", "utf8");
  const out: Array<{ key: string; comment: string; def: string }> = [];
  let pendingComment = "";
  for (const line of raw.split("\n")) {
    const t = line.trim();
    if (t.startsWith("#") || t === "") {
      if (t.startsWith("#") && !t.startsWith("# ====") && !t.startsWith("# ----")) {
        pendingComment = t.replace(/^#\s*/, "");
      }
      continue;
    }
    const eq = t.indexOf("=");
    if (eq === -1) continue;
    const key = t.slice(0, eq).trim();
    let def = t.slice(eq + 1).trim();
    let inline = "";
    const hash = def.indexOf("#");
    if (hash !== -1) {
      inline = def.slice(hash + 1).trim();
      def = def.slice(0, hash).trim();
    }
    out.push({ key, comment: inline || pendingComment, def });
    pendingComment = "";
  }
  return out;
}

async function main(): Promise<void> {
  console.log("\n=== ClaudeClaw V3 setup ===\n");

  // 1. Node version.
  const major = Number(process.versions.node.split(".")[0]);
  if (major < 20) {
    console.error(`Node ${process.versions.node} detected. ClaudeClaw needs Node 20+.`);
    process.exit(1);
  }
  console.log(`✓ Node ${process.versions.node}\n`);

  // 2. .env handling.
  if (existsSync(".env")) {
    const ans = (await ask(".env already exists. Overwrite it? (y/N) ")).trim().toLowerCase();
    if (ans !== "y") {
      console.log("Keeping existing .env. You can edit it by hand. Skipping to migrations.\n");
    } else {
      await collectEnv();
    }
  } else {
    await collectEnv();
  }

  // 3. Migrations.
  console.log("\nApplying database migrations…");
  const ran = runMigrations();
  console.log(ran.length ? `✓ Applied: ${ran.join(", ")}` : "✓ Database already up to date.");

  // 4. Telegram walkthrough.
  console.log("\n--- Telegram bot token ---");
  console.log("1. Open Telegram and message @BotFather");
  console.log("2. Send /newbot, pick a name and username");
  console.log("3. Copy the token it gives you into TELEGRAM_BOT_TOKEN in .env");
  console.log("   (For per-agent bots, repeat and fill TELEGRAM_BOT_TOKEN_<AGENT>.)");

  // 5. Service install.
  console.log("\n--- Run as a background service ---");
  if (process.platform === "darwin") {
    console.log("macOS (launchd): a starter plist is printed below. Save it to");
    console.log("  ~/Library/LaunchAgents/com.claudeclaw.orchestrator.plist then:");
    console.log("  launchctl load ~/Library/LaunchAgents/com.claudeclaw.orchestrator.plist");
  } else if (process.platform === "linux") {
    console.log("Linux (systemd): create a user unit at");
    console.log("  ~/.config/systemd/user/claudeclaw.service then:");
    console.log("  systemctl --user enable --now claudeclaw");
  } else {
    console.log("Windows: background-service setup is manual. Run `npm start` in a");
    console.log("persistent terminal or wrap it with NSSM / Task Scheduler.");
  }

  // 6. Boot check.
  console.log("\n--- Final check ---");
  console.log("Start the system with:  npm start");
  console.log("Then text your Telegram bot:  What's the current time?");
  console.log("\nSetup complete. ✓\n");

  rl.close();
  closeDb();
}

async function collectEnv(): Promise<void> {
  console.log("I'll ask for each value. Press Enter to accept the default/blank.\n");
  const entries = parseEnvExample();
  const lines: string[] = [];
  for (const e of entries) {
    const hint = e.comment ? `  (${e.comment})` : "";
    const def = e.def ? ` [${e.def}]` : "";
    const val = (await ask(`${e.key}${def}${hint}: `)).trim();
    lines.push(`${e.key}=${val || e.def}`);
  }
  writeFileSync(".env", lines.join("\n") + "\n", { mode: 0o600 });
  console.log("\n✓ Wrote .env (permissions 600). Never commit this file.\n");
}

main().catch((err) => {
  console.error("Setup failed:", err);
  rl.close();
  process.exit(1);
});
