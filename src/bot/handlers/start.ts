import { Context } from "grammy";
import { trackUserEvent, trackGroupEvent } from "../../tracking/tracker.js";
import { escapeHtml } from "../../quiz/quizManager.js";
import {
  resolveTrackShell,
  replyGroupDisabledOnce,
  replyPrivateNotParticipant,
} from "../../shell/shell.js";
import { getKursTrackMeta } from "../../kurs/kursCatalog.js";
import { getUserSolvedStatusMap } from "../../kurs/progressService.js";
import { getBotSettings } from "../../settings/botSettings.js";
import { startQuizById } from "./quiz.js";
import { buildAsosiyMenuPayload, buildQuizCodesPayload, buildKursEntryPayload } from "./menu.js";
import { handleMyStatsCommand } from "./stats.js";

/**
 * /start buyrug'i uchun handler (qobiq tizimi va chuqur havolalarni qo'llaydi)
 */
export async function handleStart(ctx: Context): Promise<void> {
  const firstName = ctx.from?.first_name || "Do'stim";
  const chatType = ctx.chat?.type;
  const chatId = ctx.chat?.id;
  const userId = ctx.from?.id;

  if (userId) {
    void trackUserEvent(userId, {
      firstName: ctx.from?.first_name,
      lastName: ctx.from?.last_name ?? null,
      username: ctx.from?.username ?? null,
      privateChatActive: chatType === "private",
    });
  }

  if ((chatType === "group" || chatType === "supergroup") && chatId) {
    void trackGroupEvent(chatId, {
      title: (ctx.chat as any)?.title || "Guruh",
      type: chatType,
      status: "active",
    });
  }

  const shell = await resolveTrackShell(ctx);

  if (shell.shell === "yopiq") {
    if (shell.reason === "group_disabled") {
      await replyGroupDisabledOnce(ctx);
    } else {
      await replyPrivateNotParticipant(ctx, shell.reason);
    }
    return;
  }

  // Deep link parametrini olish (masalan: /start quiz_KK1_1, /start quiz_KURS_D01, /start quiz_ORG0_D01)
  const rawMatch = typeof ctx.match === "string" ? ctx.match.trim() : "";
  const messageText = ctx.message?.text || "";
  const textParts = messageText.trim().split(/\s+/);
  const payload = rawMatch || (textParts.length > 1 ? textParts[1] : "");

  if (payload) {
    // ?startgroup=true orqali bot guruhga qo'shilganda Telegram `/start true` yuboradi —
    // buni quizId deb qabul qilmaslik kerak (groupWelcome allaqachon yo'riqnoma yuboradi)
    if (/^(?:true|new|add)$/i.test(payload)) {
      if (chatType === "group" || chatType === "supergroup") {
        return;
      }
    } else {
      if (/^(?:quiz_|start_)?(?:natijalar|natijalarim|stats|stat|progress)$/i.test(payload)) {
        await handleMyStatsCommand(ctx, shell);
        return;
      }
      const quizId = payload.replace(/^(quiz_|start_)/i, "");
      await startQuizById(ctx, quizId);
      return;
    }
  }

  if (shell.shell === "kurs") {
    const [settings, solvedMap] = await Promise.all([
      getBotSettings(),
      shell.context === "private" && userId ? getUserSolvedStatusMap(userId) : Promise.resolve(undefined),
    ]);
    const trackMeta = getKursTrackMeta(shell.trackId);
    const greeting =
      shell.context === "private"
        ? shell.allowedTracks.length > 1
          ? `👋 <b>Assalomu alaykum, ${escapeHtml(firstName)}!</b>\nJDA Kimyo yopiq kurslar bo‘limiga xush kelibsiz.`
          : shell.trackId === "k0_ch1"
          ? `👋 <b>Assalomu alaykum, ${escapeHtml(firstName)}!</b>\n«Kimyo 0 dan» kursi testlar bo‘limiga xush kelibsiz.`
          : `👋 <b>Assalomu alaykum, ${escapeHtml(firstName)}!</b>\n«${escapeHtml(trackMeta.title)}» kursi testlar bo‘limiga xush kelibsiz.`
        : shell.trackId === "k0_ch1"
        ? `🧪 <b>JDA Kimyo Quiz Boti («Kimyo 0 dan» kursi) faol!</b>`
        : `🧪 <b>JDA Kimyo Quiz Boti («${escapeHtml(trackMeta.title)}») faol!</b>`;
    const menu = buildKursEntryPayload(shell.allowedTracks, greeting, settings, {
      showStatsButton: shell.context === "private",
      hasPublicPrivateAccess: shell.context === "private" && Boolean(shell.hasPublicPrivateAccess),
      allowedQuizIdsByTrack: shell.allowedQuizIdsByTrack,
      cohortLabel: shell.cohortLabel,
      solvedMap,
    });
    await ctx.reply(menu.text, {
      parse_mode: "HTML",
      reply_markup: menu.reply_markup,
    });
    return;
  }

  // Asosiy guruh qobig'i (yoki shaxsiy VIP ruxsat)
  const menu =
    chatType === "private"
      ? buildAsosiyMenuPayload({
          greetingPrefix: `👋 Assalomu alaykum, <b>${escapeHtml(firstName)}</b>!`,
          expiresAt: shell.publicPrivateExpiresAt,
        })
      : buildQuizCodesPayload("🧪 <b>JDA Kimyo Quiz Boti faol!</b>");
  await ctx.reply(menu.text, {
    parse_mode: "HTML",
    reply_markup: menu.reply_markup,
  });
}
