import { Context } from "grammy";
import { getQuizById } from "../../quiz/questions.js";
import { quizManager, shuffleArray } from "../../quiz/quizManager.js";
import { isGroupAdmin } from "../guards/adminGuard.js";
import { checkGroupSize } from "../guards/groupSizeGuard.js";
import { trackGroupEvent } from "../../tracking/tracker.js";
import {
  isKursQuizUnlocked,
  resolveTrackShell,
  replyGroupDisabledOnce,
  replyPrivateNotParticipant,
} from "../../shell/shell.js";
import {
  getKursItemByQuizId,
  getKursTrackIdFromQuizId,
  getKursTrackMeta,
  parseKursQuizId,
} from "../../kurs/kursRepository.js";
import { getUserSolvedStatusMap } from "../../kurs/progressService.js";
import { getBotSettings, getTrackEffectiveSettings } from "../../settings/botSettings.js";
import { buildAsosiyMenuPayload, buildQuizCodesPayload, buildKursEntryPayload } from "./menu.js";

/**
 * /quiz buyrug'i uchun handler:
 * - Argumentsiz (/quiz) yuborilsa: joriy qobiqqa mos inline menyuni ochadi
 * - Argument bilan (/quiz <id>) yuborilsa: o'sha quizni boshlaydi
 */
export async function handleQuizCommand(ctx: Context): Promise<void> {
  const shell = await resolveTrackShell(ctx);
  if (shell.shell === "yopiq") {
    if (shell.reason === "group_disabled") {
      await replyGroupDisabledOnce(ctx);
    } else {
      await replyPrivateNotParticipant(ctx, shell.reason);
    }
    return;
  }

  const matchText = typeof ctx.match === "string" ? ctx.match.trim() : "";
  const messageText = ctx.message?.text || "";
  const parts = messageText.trim().split(/\s+/);
  const rawArgStr = matchText || (parts.length > 1 ? parts.slice(1).join(" ") : "");
  const argTokens = rawArgStr.trim() ? rawArgStr.trim().split(/\s+/) : [];
  const arg = argTokens[0] || "";
  const parsedCount = argTokens[1] ? parseInt(argTokens[1], 10) : NaN;
  const questionLimit =
    Number.isInteger(parsedCount) && parsedCount >= 5 && parsedCount <= 200
      ? parsedCount
      : undefined;

  if (arg) {
    await startQuizById(ctx, arg, { questionLimit });
    return;
  }

  if (shell.shell === "kurs") {
    const [settings, solvedMap] = await Promise.all([
      getBotSettings(),
      shell.context === "private" && ctx.from?.id
        ? getUserSolvedStatusMap(ctx.from.id)
        : Promise.resolve(undefined),
    ]);
    const menu = buildKursEntryPayload(shell.allowedTracks, "", settings, {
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

  const menu =
    ctx.chat?.type === "private"
      ? buildAsosiyMenuPayload({ expiresAt: shell.publicPrivateExpiresAt })
      : buildQuizCodesPayload();
  await ctx.reply(menu.text, {
    parse_mode: "HTML",
    reply_markup: menu.reply_markup,
  });
}

/**
 * /menu yoki /darslar buyrug'i — joriy qobiqqa mos interaktiv menyuni ochadi
 */
export async function handleMenuCommand(ctx: Context): Promise<void> {
  const shell = await resolveTrackShell(ctx);
  if (shell.shell === "yopiq") {
    if (shell.reason === "group_disabled") {
      await replyGroupDisabledOnce(ctx);
    } else {
      await replyPrivateNotParticipant(ctx, shell.reason);
    }
    return;
  }

  if (shell.shell === "kurs") {
    const [settings, solvedMap] = await Promise.all([
      getBotSettings(),
      shell.context === "private" && ctx.from?.id
        ? getUserSolvedStatusMap(ctx.from.id)
        : Promise.resolve(undefined),
    ]);
    const menu = buildKursEntryPayload(shell.allowedTracks, "", settings, {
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

  const menu =
    ctx.chat?.type === "private"
      ? buildAsosiyMenuPayload({
          greetingPrefix: "🧪 <b>JDA Kimyo Quiz menyusi</b>",
          expiresAt: shell.publicPrivateExpiresAt,
        })
      : buildQuizCodesPayload("🧪 <b>JDA Kimyo Quiz menyusi</b>");
  await ctx.reply(menu.text, {
    parse_mode: "HTML",
    reply_markup: menu.reply_markup,
  });
}

/**
 * /quiz_<ID> yoki /start_<ID> buyruqlari uchun handler
 */
export async function handleQuizByIdCommand(ctx: Context): Promise<void> {
  const match = ctx.match;
  const text = ctx.message?.text || "";
  const textParts = text.trim().split(/\s+/);
  let quizId = "";
  if (Array.isArray(match) && typeof match[1] === "string") {
    quizId = match[1].trim();
  } else if (typeof match === "string" && match.trim()) {
    quizId = match.trim().replace(/^\/?(quiz_|start_)/i, "");
  } else {
    const command = textParts[0] || "";
    const withoutBotName = command.split("@")[0];
    quizId = withoutBotName.replace(/^\/(quiz_|start_)/i, "");
  }
  const parsedCount = textParts[1] ? parseInt(textParts[1], 10) : NaN;
  const questionLimit =
    Number.isInteger(parsedCount) && parsedCount >= 5 && parsedCount <= 200
      ? parsedCount
      : undefined;

  await startQuizById(ctx, quizId, { questionLimit });
}

/**
 * Berilgan quizId bo'yicha quizni boshlash yordamchi funksiyasi.
 * Qobiq izolatsiyasi (asosiy vs kurs bo'limlari) va guruh hajmi (faqat asosiy guruhda >= 12) tekshiriladi.
 */
export async function startQuizById(
  ctx: Context,
  quizId: string,
  options?: { fromCallback?: boolean; callbackSuccessText?: string; questionLimit?: number }
): Promise<void> {
  const chatType = ctx.chat?.type;
  const chatId = ctx.chat?.id;
  const isCallback = Boolean(options?.fromCallback || ctx.callbackQuery);

  if (!chatId) return;

  if (chatType === "group" || chatType === "supergroup") {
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

  const sendFeedback = async (msg: string, alert = true) => {
    if (isCallback) {
      await ctx.answerCallbackQuery({ text: msg, show_alert: alert }).catch(() => {});
    } else {
      await ctx.reply(msg);
    }
  };

  // Qobiq va bo'lim bo'yicha qat'iy izolatsiya va quizni topish
  let quiz;
  if (shell.shell === "kurs") {
    const parsedKurs = parseKursQuizId(quizId);
    if (!parsedKurs) {
      if (shell.context === "private" && shell.hasPublicPrivateAccess) {
        const publicQuiz = getQuizById(quizId);
        if (!publicQuiz) {
          await sendFeedback(
            `❌ Bunday test topilmadi: «${quizId}». /menu orqali barcha testlarni ko‘ring.`
          );
          return;
        }
        quiz = publicQuiz;
      } else {
        const activeTrackMeta = getKursTrackMeta(shell.trackId);
        await sendFeedback(
          shell.trackId === "k0_ch1"
            ? "⚠️ Bu chatda faqat «Kimyo 0 dan» kursi testlari ishlaydi."
            : `⚠️ Bu chatda faqat «${activeTrackMeta.title}» kursi testlari ishlaydi.`
        );
        return;
      }
    } else {
      if (!shell.allowedTracks.includes(parsedKurs.trackId)) {
        const targetMeta = getKursTrackMeta(parsedKurs.trackId);
        if (shell.context === "group") {
          const groupMeta = getKursTrackMeta(shell.trackId);
          await sendFeedback(
            shell.trackId === "k0_ch1"
              ? "⚠️ Bu guruhda faqat «Kimyo 0 dan» kursi (1-bo‘lim) testlari ishlaydi."
              : `⚠️ Bu guruhda faqat «${groupMeta.title}» testlari ishlaydi.`
          );
        } else {
          const settings = await getBotSettings();
          await sendFeedback(
            `❌ Sizda «${targetMeta.title}» bo‘limiga ruxsat yo‘q. Murojaat: ${settings.adminContact}`
          );
        }
        return;
      }

      const settings = await getBotSettings();
      const trackSettings = getTrackEffectiveSettings(settings, parsedKurs.trackId);
      if (!trackSettings.enabled) {
        const targetMeta = getKursTrackMeta(parsedKurs.trackId);
        await sendFeedback(`⏸ «${targetMeta.title}» bo‘limi testlari vaqtincha yopiq.`);
        return;
      }

      const loadedItem = getKursItemByQuizId(parsedKurs.quizId);
      const baseKursQuiz = loadedItem?.quiz;
      if (!baseKursQuiz || !loadedItem) {
        await sendFeedback(`❌ Bunday kurs testi topilmadi: «${quizId}»`);
        return;
      }

      if (loadedItem.faol === false) {
        await sendFeedback("⏸ Ushbu dars testi hozircha vaqtincha yopiq.");
        return;
      }

      if (!isKursQuizUnlocked(parsedKurs.quizId, shell.allowedQuizIdsByTrack)) {
        await sendFeedback("🔒 Ushbu test sizning guruhingiz uchun hali ochilmagan.");
        return;
      }

      const kursTimeSec = trackSettings.questionTimeSeconds || 25;
      const passThresholdPercent = loadedItem.hasCustomPassThreshold
        ? loadedItem.otishChegarasiFoiz
        : trackSettings.passThresholdPercent;
      quiz = {
        ...baseKursQuiz,
        trackId: parsedKurs.trackId,
        tur: parsedKurs.tur,
        darsNumber: parsedKurs.dars,
        passThresholdPercent,
        questions: baseKursQuiz.questions.map((q) => ({
          ...q,
          timeLimitSeconds: kursTimeSec,
        })),
      };
    }
  } else {
    // shell.shell === "asosiy"
    const kursTrackId = getKursTrackIdFromQuizId(quizId);
    if (kursTrackId) {
      const trackLabel =
        kursTrackId === "k0_ch1" ? "Kimyo 0 dan" : getKursTrackMeta(kursTrackId).title;
      await sendFeedback(
        `❌ Bu test faqat «${trackLabel}» kursi guruhlari va ishtirokchilari uchun mo‘ljallangan.`
      );
      return;
    }
    quiz = getQuizById(quizId);
    if (!quiz) {
      await sendFeedback(
        `❌ Bunday test topilmadi: «${quizId}». Test kodlarini @jdaquizkod kanalidan oling.`
      );
      return;
    }

    // Guruh hajmi (>= 12 kishi) FAQAT asosiy guruhlarga tatbiq etiladi; shaxsiy VIP foydalanuvchi bundan mustasno
    if (ctx.chat?.type === "private") {
      if (!shell.hasPublicPrivateAccess) {
        await replyPrivateNotParticipant(ctx, "not_participant");
        return;
      }
    } else {
      const groupSize = await checkGroupSize(ctx);
      if (!groupSize.allowed) {
        await sendFeedback(groupSize.message);
        return;
      }
    }
  }

  // Agar tezkor rejim (masalan 20 ta savol) tanlangan bo'lsa, asl quizni o'zgartirmasdan qisqartirilgan nusxa yaratamiz
  const limit = options?.questionLimit;
  if (
    limit !== undefined &&
    Number.isInteger(limit) &&
    limit >= 5 &&
    limit < quiz.questions.length
  ) {
    const sampledQuestions = shuffleArray(quiz.questions)
      .slice(0, limit)
      .map((q) => ({ ...q, options: [...q.options] }));
    quiz = {
      ...quiz,
      title: `${quiz.title} (Tezkor ${limit} ta)`,
      questions: sampledQuestions,
    };
  }

  const canQueue = quizManager.isQuizActive(chatId) && await isGroupAdmin(ctx);
  const result = await quizManager.startQuiz(chatId, quiz, ctx.api as any, canQueue);
  if (!result.success) {
    if (result.pausedSessionId) {
      const pauseMarkup = {
        inline_keyboard: [
          [
            {
              text: "▶️ Davom ettirish",
              callback_data: `resume_quiz_${chatId}_${result.pausedSessionId}`,
            },
            {
              text: "🛑 Bekor qilish",
              callback_data: `stop_quiz_${result.pausedSessionId}`,
            },
          ],
        ],
      };
      if (isCallback) {
        await ctx.answerCallbackQuery({ text: result.message, show_alert: true }).catch(() => {});
      }
      await ctx.reply(
        `${result.message}\n\nYangi test boshlash uchun avval pauzadagi testni davom ettiring yoki bekor qiling:`,
        { reply_markup: pauseMarkup }
      );
      return;
    }
    await sendFeedback(result.message);
    return;
  }

  if (result.queued) {
    await sendFeedback(result.message, false);
    return;
  }

  if (isCallback) {
    await ctx
      .answerCallbackQuery({ text: options?.callbackSuccessText || "▶️ Test boshlanmoqda!" })
      .catch(() => {});
  }
}

export async function handleStopQuizCallback(ctx: Context): Promise<void> {
  const chatId = ctx.chat?.id;
  const sessionId = Array.isArray(ctx.match) ? ctx.match[1] : undefined;
  if (!chatId || !sessionId) return;

  if (ctx.chat?.type !== "private" && !(await isGroupAdmin(ctx))) {
    await ctx.answerCallbackQuery({ text: "Testni faqat guruh admini to‘xtata oladi.", show_alert: true });
    return;
  }

  const stopped = await quizManager.stopQuiz(chatId, ctx.api, sessionId);
  await ctx.answerCallbackQuery({ text: stopped ? "Test to‘xtatildi." : "Bu test endi faol emas." });
}

/**
 * Eski «✅ A’zo bo‘ldim — tekshirish» inline tugmasi uchun handler (3.1):
 * Eski xabarlardagi tugmalar xato bermasligi uchun saqlanadi.
 */
export async function handleCheckSubscriptionCallback(ctx: Context): Promise<void> {
  await ctx.answerCallbackQuery({
    text: "Obuna endi talab qilinmaydi",
  });
}

/**
 * «🔄 Qayta yechish» inline tugmasi bosilganda (callback_data: restart_quiz_<quizId>)
 */
export async function handleRestartQuizCallback(ctx: Context): Promise<void> {
  const data = ctx.callbackQuery?.data || "";
  const quizId = data.replace(/^restart_quiz_/, "");
  await startQuizById(ctx, quizId, {
    fromCallback: true,
    callbackSuccessText: "🔄 Quiz qayta boshlanmoqda!",
  });
}

/**
 * «🔁 Xatolarimni qayta yechish» inline tugmasi (faqat shaxsiy chatda, callback_data: retry_wrong_<token>)
 */
export async function handleRetryWrongCallback(ctx: Context): Promise<void> {
  const chatId = ctx.chat?.id;
  const userId = ctx.from?.id;
  if (!chatId || !userId || ctx.chat?.type !== "private" || chatId <= 0) {
    await ctx
      .answerCallbackQuery({
        text: "⚠️ Xatolarni qayta yechish faqat shaxsiy chatda ishlaydi.",
        show_alert: true,
      })
      .catch(() => {});
    return;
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

  const data = ctx.callbackQuery?.data || "";
  const token = data.replace(/^retry_wrong_/, "").trim();
  const entry = token ? quizManager.getMistakeRetryEntry(token) : undefined;
  if (!entry || entry.chatId !== chatId || entry.userId !== userId) {
    await ctx
      .answerCallbackQuery({
        text: "⏳ Bu xatolar ro‘yxati muddati tugagan yoki topilmadi.",
        show_alert: true,
      })
      .catch(() => {});
    return;
  }

  const parsedKurs = parseKursQuizId(entry.sourceQuizId);
  if (parsedKurs) {
    if (shell.shell !== "kurs" || !shell.allowedTracks.includes(parsedKurs.trackId)) {
      await ctx
        .answerCallbackQuery({
          text: "⚠️ Sizda ushbu kurs bo‘limiga ruxsat yo‘q.",
          show_alert: true,
        })
        .catch(() => {});
      return;
    }
    const settings = await getBotSettings();
    if (!getTrackEffectiveSettings(settings, parsedKurs.trackId).enabled) {
      await ctx
        .answerCallbackQuery({
          text: `⏸ «${getKursTrackMeta(parsedKurs.trackId).title}» bo‘limi testlari vaqtincha yopiq.`,
          show_alert: true,
        })
        .catch(() => {});
      return;
    }
    const loadedItem = getKursItemByQuizId(parsedKurs.quizId);
    if (
      !loadedItem ||
      loadedItem.faol === false ||
      !isKursQuizUnlocked(parsedKurs.quizId, shell.allowedQuizIdsByTrack)
    ) {
      await ctx
        .answerCallbackQuery({
          text: "🔒 Ushbu dars testi hozircha yopiq.",
          show_alert: true,
        })
        .catch(() => {});
      return;
    }
  } else if (!shell.hasPublicPrivateAccess) {
    await replyPrivateNotParticipant(ctx, "not_participant");
    return;
  }

  const result = await quizManager.startQuiz(chatId, entry.quiz, ctx.api as any, false);
  if (!result.success) {
    await ctx.answerCallbackQuery({ text: result.message, show_alert: true }).catch(() => {});
    return;
  }

  await ctx
    .answerCallbackQuery({
      text: `🔁 Xato qilingan ${entry.quiz.questions.length} ta savol boshlanmoqda!`,
    })
    .catch(() => {});
}

/**
 * /resume buyrug'i — Pauzadagi quizni qolgan joyidan davom ettirish.
 */
export async function handleResumeQuizCommand(ctx: Context): Promise<void> {
  const chatId = ctx.chat?.id;
  if (!chatId) return;

  const shell = await resolveTrackShell(ctx);
  if (shell.shell === "yopiq") {
    if (shell.reason === "group_disabled") {
      await replyGroupDisabledOnce(ctx);
    } else {
      await replyPrivateNotParticipant(ctx, shell.reason);
    }
    return;
  }

  if (!quizManager.isQuizPaused(chatId)) {
    await ctx.reply("ℹ️ Hozirda pauza qilingan quiz mavjud emas.");
    return;
  }

  const session = quizManager.getSession(chatId);
  if (session) {
    const parsedKurs = parseKursQuizId(session.quiz.id);
    if (shell.shell === "kurs") {
      if (!parsedKurs) {
        if (!(shell.context === "private" && shell.hasPublicPrivateAccess)) {
          await ctx.reply("⚠️ Bu chatda faqat yopiq kurs testlari ishlaydi.");
          return;
        }
      } else {
        if (!shell.allowedTracks.includes(parsedKurs.trackId)) {
          const groupMeta = getKursTrackMeta(shell.trackId);
          await ctx.reply(`⚠️ Bu chatda faqat «${groupMeta.title}» testlarini davom ettirish mumkin.`);
          return;
        }
        const settings = await getBotSettings();
        if (!getTrackEffectiveSettings(settings, parsedKurs.trackId).enabled) {
          const trackMeta = getKursTrackMeta(parsedKurs.trackId);
          await ctx.reply(`⏸ «${trackMeta.title}» bo‘limi testlari hozircha vaqtincha yopiq.`);
          return;
        }
        const loadedResumeItem = getKursItemByQuizId(parsedKurs.quizId);
        if (
          loadedResumeItem?.faol === false ||
          !isKursQuizUnlocked(parsedKurs.quizId, shell.allowedQuizIdsByTrack)
        ) {
          await ctx.reply("🔒 Ushbu test hozircha sizning guruhingiz uchun yopiq.");
          return;
        }
      }
    }
    if (shell.shell === "asosiy" && parsedKurs) {
      await ctx.reply("⚠️ Kurs testini asosiy guruhda davom ettirib bo'lmaydi.");
      return;
    }
  }

  if (shell.shell === "asosiy" && ctx.chat?.type !== "private") {
    const groupSize = await checkGroupSize(ctx);
    if (!groupSize.allowed) {
      await ctx.reply(groupSize.message);
      return;
    }
  }

  const res = await quizManager.resumeQuiz(chatId, ctx.api as any);
  if (!res.success) {
    await ctx.reply(res.message);
  }
}

export const handleResumeCommand = handleResumeQuizCommand;

/**
 * «▶️ Qolgan joyidan davom ettirish» inline tugmasi bosilganda
 * Format: resume_quiz_<chatId>_<sessionId>
 */
export async function handleResumeQuizCallback(ctx: Context): Promise<void> {
  const chatId = ctx.chat?.id;
  if (!chatId) {
    await ctx.answerCallbackQuery({
      text: "⚠️ Bu tugma faqat tegishli chatda ishlaydi.",
      show_alert: true,
    });
    return;
  }

  const data = ctx.callbackQuery?.data || "";
  const match = data.match(/^resume_quiz_(-?\d+)_(.+)$/);
  if (!match) {
    await ctx.answerCallbackQuery({
      text: "⚠️ Ushbu tugma eski yoki yaroqsiz sessiyaga tegishli.",
      show_alert: true,
    });
    return;
  }

  const targetChatId = Number(match[1]);
  const expectedSessionId = match[2];

  if (targetChatId !== chatId) {
    await ctx.answerCallbackQuery({
      text: "⚠️ Bu tugma boshqa chatdagi quizga tegishli.",
      show_alert: true,
    });
    return;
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

  const session = quizManager.getSession(chatId);
  if (session) {
    const parsedKurs = parseKursQuizId(session.quiz.id);
    if (shell.shell === "kurs") {
      if (!parsedKurs) {
        if (!(shell.context === "private" && shell.hasPublicPrivateAccess)) {
          await ctx.answerCallbackQuery({
            text: "⚠️ Bu chatda faqat yopiq kurs testlari ishlaydi.",
            show_alert: true,
          });
          return;
        }
      } else {
        if (!shell.allowedTracks.includes(parsedKurs.trackId)) {
          const groupMeta = getKursTrackMeta(shell.trackId);
          await ctx.answerCallbackQuery({
            text: `⚠️ Bu chatda faqat «${groupMeta.title}» testlarini davom ettirish mumkin.`,
            show_alert: true,
          });
          return;
        }
        const settings = await getBotSettings();
        if (!getTrackEffectiveSettings(settings, parsedKurs.trackId).enabled) {
          const trackMeta = getKursTrackMeta(parsedKurs.trackId);
          await ctx.answerCallbackQuery({
            text: `⏸ «${trackMeta.title}» bo‘limi testlari hozircha vaqtincha yopiq.`,
            show_alert: true,
          });
          return;
        }
        const loadedResumeCbItem = getKursItemByQuizId(parsedKurs.quizId);
        if (
          loadedResumeCbItem?.faol === false ||
          !isKursQuizUnlocked(parsedKurs.quizId, shell.allowedQuizIdsByTrack)
        ) {
          await ctx.answerCallbackQuery({
            text: "🔒 Ushbu test hozircha sizning guruhingiz uchun yopiq.",
            show_alert: true,
          });
          return;
        }
      }
    }
    if (shell.shell === "asosiy" && parsedKurs) {
      await ctx.answerCallbackQuery({
        text: "⚠️ Kurs testini asosiy guruhda davom ettirib bo'lmaydi.",
        show_alert: true,
      });
      return;
    }
  }

  if (shell.shell === "asosiy" && ctx.chat?.type !== "private") {
    const groupSize = await checkGroupSize(ctx);
    if (!groupSize.allowed) {
      await ctx.answerCallbackQuery({
        text: groupSize.message,
        show_alert: true,
      });
      return;
    }
  }

  const res = await quizManager.resumeQuiz(chatId, ctx.api as any, expectedSessionId);
  if (!res.success) {
    await ctx.answerCallbackQuery({
      text: res.message,
      show_alert: true,
    });
    return;
  }

  await ctx.answerCallbackQuery({
    text: "▶️ Quiz davom ettirilmoqda!",
  });
}

/**
 * /stop va /stopquiz buyrug'i uchun handler.
 * Guruhda: faqat guruh administratorlari to'xtata oladi.
 * Shaxsiy chatda (Q6): foydalanuvchi o'z quizini admin tekshiruvisiz to'xtata oladi.
 */
export async function handleStopQuizCommand(ctx: Context): Promise<void> {
  const chatType = ctx.chat?.type;
  const chatId = ctx.chat?.id;

  if (!chatId) return;

  if (chatType === "private") {
    if (!quizManager.isQuizActive(chatId)) {
      const shell = await resolveTrackShell(ctx);
      if (shell.shell === "yopiq") {
        if (shell.reason === "group_disabled") {
          await replyGroupDisabledOnce(ctx);
        } else {
          await replyPrivateNotParticipant(ctx, shell.reason);
        }
        return;
      }
      await ctx.reply("ℹ️ Hozirda faol quiz yo'q.");
      return;
    }
    await quizManager.stopQuiz(chatId, ctx.api as any);
    return;
  }

  if (chatType !== "group" && chatType !== "supergroup") {
    return;
  }

  if (!quizManager.isQuizActive(chatId)) {
    const shell = await resolveTrackShell(ctx);
    if (shell.shell === "yopiq") {
      await replyGroupDisabledOnce(ctx);
      return;
    }
  }

  const admin = await isGroupAdmin(ctx);
  if (!admin) {
    await ctx.reply("⛔ Quizni to'xtatish huquqi faqat guruh adminlariga berilgan!");
    return;
  }

  if (!quizManager.isQuizActive(chatId)) {
    await ctx.reply("ℹ️ Hozir bu guruhda faol quiz mavjud emas.");
    return;
  }

  await quizManager.stopQuiz(chatId, ctx.api as any);
}
