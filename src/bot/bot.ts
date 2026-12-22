import { Bot, type Context } from "grammy";
import { handleStart } from "./handlers/start.js";
import { handleHelp } from "./handlers/help.js";
import {
  handleQuizCommand,
  handleMenuCommand,
  handleQuizByIdCommand,
  handleStopQuizCommand,
  handleStopQuizCallback,
  handleCheckSubscriptionCallback,
  handleRestartQuizCallback,
  handleRetryWrongCallback,
  handleResumeQuizCallback,
  handleResumeCommand,
} from "./handlers/quiz.js";
import { handleMenuCallback } from "./handlers/menu.js";
import { handleMyStatsCommand, handleGroupLeaderboardCommand } from "./handlers/stats.js";
import { handleInlineQuery } from "./handlers/inlineQuery.js";
import { handlePollAnswer } from "./handlers/pollAnswer.js";
import { handleMyChatMember, handleNewChatMembers } from "./handlers/groupWelcome.js";
import { trackGroupUpdate } from "../tracking/groupRegistry.js";
import { invalidateParticipantCache } from "../shell/shell.js";

export function createBot(token: string): Bot {
  const bot = new Bot(token);
  bot.use(trackGroupUpdate);

  // Guruhga yangi a'zo qo'shilganda yoki chiqqanda shaxsiy chat ruxsat keshini darhol yangilash (10 daqiqa kutmaslik uchun)
  bot.on("chat_member", async (ctx) => {
    const uid = ctx.chatMember?.new_chat_member?.user?.id;
    if (uid) invalidateParticipantCache(uid);
  });
  bot.on(":left_chat_member", async (ctx) => {
    const uid = ctx.message?.left_chat_member?.id;
    if (uid) invalidateParticipantCache(uid);
  });

  // Bot guruhga qo'shilganda yo'riqnoma yuborish
  bot.on("my_chat_member", handleMyChatMember);
  bot.on(":new_chat_members", async (ctx) => {
    for (const u of ctx.message?.new_chat_members || []) {
      if (u?.id) invalidateParticipantCache(u.id);
    }
    await handleNewChatMembers(ctx);
  });

  const cleanGroupCommand = (handler: (ctx: Context) => Promise<void>) =>
    async (ctx: Context) => {
      const recipient = ctx.message?.text?.match(/^\/\S+?@(\w+)(?=\s|$)/)?.[1];
      if (recipient && recipient.toLowerCase() !== ctx.me.username.toLowerCase()) return;

      try {
        await handler(ctx);
      } finally {
        if (ctx.chat?.type === "group" || ctx.chat?.type === "supergroup") {
          await ctx.deleteMessage().catch((err: any) => {
            const desc = String(err?.description || err?.message || err || "");
            if (/message can't be deleted|not enough rights|message to delete not found/i.test(desc)) {
              return;
            }
            console.warn(`[Bot] Guruhdagi buyruq xabarini o‘chirib bo‘lmadi (${ctx.chat?.id}):`, err);
          });
        }
      }
    };

  bot.command("start", cleanGroupCommand(handleStart));
  bot.command(["menu", "darslar"], cleanGroupCommand(handleMenuCommand));
  bot.command("help", cleanGroupCommand(handleHelp));
  bot.command(["natijalar", "natijalarim", "stat", "stats"], cleanGroupCommand(handleMyStatsCommand));
  bot.command(["reyting", "top"], cleanGroupCommand(handleGroupLeaderboardCommand));
  bot.command("resume", cleanGroupCommand(handleResumeCommand));
  bot.hears(/^\/(?:quiz|start)_([a-zA-Z0-9_]+)(?:@\w+)?(?:\s.*)?$/i, cleanGroupCommand(handleQuizByIdCommand));
  bot.command("quiz", cleanGroupCommand(handleQuizCommand));
  bot.command(["stop", "stopquiz"], cleanGroupCommand(handleStopQuizCommand));
  bot.callbackQuery(/^stop_quiz_(.+)$/, handleStopQuizCallback);

  // Obunani qayta tekshirish («✅ A’zo bo‘ldim — tekshirish» callback query)
  bot.callbackQuery(/^check_sub_(.+)$/, handleCheckSubscriptionCallback);

  // Quizni qayta boshlash («🔄 Qayta yechish» callback query)
  bot.callbackQuery(/^restart_quiz_(.+)$/, handleRestartQuizCallback);

  // Shaxsiy chatda xato qilingan savollarni qayta yechish («🔁 Xatolarimni qayta yechish»)
  bot.callbackQuery(/^retry_wrong_(.+)$/, handleRetryWrongCallback);

  // Aqlli pauzadan davom ettirish («▶️ Qolgan joyidan davom ettirish» callback query)
  bot.callbackQuery(/^resume_quiz(?:_|$)/, handleResumeQuizCallback);

  // Inline menyu (m:k:..., m:a:... va m:s:...) callback querylari
  bot.callbackQuery(/^m:(?:k|a|s):/, handleMenuCallback);

  // Inline query (@jdakimyoquizbot ...) kartochkalari
  bot.on("inline_query", handleInlineQuery);

  // Telegram Quiz Poll javoblarini eshitish
  bot.on("poll_answer", handlePollAnswer);

  // Xatoliklarni tutish (error handling)
  bot.catch((err) => {
    const ctx = err.ctx;
    console.error(`[Bot Error] Update ${ctx.update.update_id} bajarilishida xatolik:`, err.error);
  });

  return bot;
}

/**
 * Telegram chap pastki «Menu» tugmasida tushunarli o'zbekcha buyruqlarni chiqarish
 */
export async function syncBotCommands(api: Bot["api"]): Promise<void> {
  if (!api || typeof api.setMyCommands !== "function") return;

  const privateCommands = [
    { command: "menu", description: "📚 Kurs darslari va testlar menyusi" },
    { command: "natijalar", description: "📊 Mening natijalarim va o‘zlashtirish" },
    { command: "resume", description: "▶️ Pauzadagi testni davom ettirish" },
    { command: "stop", description: "⏹ Faol testni to‘xtatish" },
    { command: "help", description: "📖 Qo‘llanma va qoidalar" },
  ];

  const groupCommands = [
    { command: "menu", description: "📚 Testlar menyusi" },
    { command: "reyting", description: "🏆 Guruh Top-10 peshqadamlari" },
    { command: "resume", description: "▶️ Pauzadagi testni davom ettirish" },
    { command: "help", description: "📖 Qo‘llanma va buyruqlar" },
  ];

  const groupAdminCommands = [
    ...groupCommands,
    { command: "stop", description: "⏹ Faol testni to‘xtatish (admin)" },
  ];

  await Promise.all([
    api.setMyCommands(privateCommands, { scope: { type: "default" } }),
    api.setMyCommands(privateCommands, { scope: { type: "all_private_chats" } }),
    api.setMyCommands(groupCommands, { scope: { type: "all_group_chats" } }),
    api.setMyCommands(groupAdminCommands, { scope: { type: "all_chat_administrators" } }),
  ]);
}
