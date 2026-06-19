import TelegramBot from "node-telegram-bot-api";
import { config } from "./config.ts";
import { handleMessage } from "./orchestrator.ts";
import { maybeHandleWarroom } from "./warroom.ts";
import { transcribe } from "./voice.ts";
import { audit } from "./audit.ts";

// Telegram bridge. Long-polls for messages, routes them through the war room
// (slash commands) or the orchestrator (everything else), and sends replies
// back. Voice notes are transcribed first. An optional allow-list restricts who
// can talk to the bot.

function allowed(userId: number | undefined): boolean {
  if (config.telegram.allowedUserIds.length === 0) return true;
  return userId !== undefined && config.telegram.allowedUserIds.includes(String(userId));
}

export function startBot(): TelegramBot | null {
  if (!config.telegram.token) {
    console.warn("[bot] TELEGRAM_BOT_TOKEN not set; Telegram bridge disabled.");
    return null;
  }

  const bot = new TelegramBot(config.telegram.token, { polling: true });

  bot.on("message", async (msg) => {
    const chatId = String(msg.chat.id);
    if (!allowed(msg.from?.id)) {
      await bot.sendMessage(chatId, "You're not on this bot's allow-list.");
      return;
    }

    audit({
      actorType: "user",
      actorId: String(msg.from?.id ?? "unknown"),
      action: "inbound_message",
      target: "telegram",
      payload: { chatId, hasVoice: !!msg.voice },
    });

    try {
      // Voice note inbound: download and transcribe, then treat as text.
      let text = msg.text ?? "";
      if (msg.voice) {
        const link = await bot.getFileLink(msg.voice.file_id);
        const audio = Buffer.from(await (await fetch(link)).arrayBuffer());
        text = await transcribe(audio, "note.ogg");
        await bot.sendMessage(chatId, `🎙️ Heard: “${text}”`);
      }
      if (!text) return;

      // War room slash commands stream each agent's reply as it lands.
      const handledWarroom = await maybeHandleWarroom(text, async (agentId, reply) => {
        await bot.sendMessage(chatId, `*${agentId}*\n${reply}`, { parse_mode: "Markdown" });
      });
      if (handledWarroom) return;

      await bot.sendChatAction(chatId, "typing");
      const result = await handleMessage({ channel: "telegram", chatId, text });
      await bot.sendMessage(chatId, result.text);
    } catch (err) {
      await bot.sendMessage(chatId, `⚠️ ${(err as Error).message}`);
    }
  });

  bot.on("polling_error", (err) => console.error("[bot] polling error:", err.message));
  console.log("[bot] Telegram bridge started (long polling).");
  return bot;
}
