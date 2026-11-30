import { Context } from "grammy";
import { escapeHtml } from "../../quiz/quizManager.js";
import {
  formatKursQuizId,
  getActiveKursLessons,
  getKursItemByQuizId,
  getKursLessonByNumber,
  getKursTrackMeta,
  isValidKursContentType,
  isValidKursTrackId,
  KursContentType,
  KursTrackId,
  LoadedKursLesson,
  parseKursQuizId,
} from "../../kurs/kursRepository.js";
import {
  resolveTrackShell,
  replyGroupDisabledOnce,
  replyPrivateNotParticipant,
} from "../../shell/shell.js";
import { getBotSettings, getTrackEffectiveSettings } from "../../settings/botSettings.js";
import { startQuizById } from "./quiz.js";
import {
  editOrReplyMenu,
  MenuMessagePayload,
  shouldPreservePreviousMessage,
} from "./menuUtils.js";
import { handleStatsCallback } from "./stats.js";

export type { MenuMessagePayload };
export { editOrReplyMenu };

export const STATS_BUTTON = { text: "📊 Mening natijalarim", callback_data: "m:s:home" };

const PAGE_SIZE = 8;

const TRACK_ICON: Record<KursTrackId, string> = {
  k0_ch1: "📘",
  k0_ch2: "📗",
  org_0: "🧪",
};

const TUR_LABELS: Record<KursContentType, { icon: string; plural: string; noun: string }> = {
  dars: { icon: "📖", plural: "Dars testlari", noun: "dars" },
  masala: { icon: "🧮", plural: "Masala to‘plamlari", noun: "masala to‘plami" },
  nazorat: { icon: "📝", plural: "Nazorat testlari", noun: "nazorat testi" },
};

function trackExtraTypesCount(trackId: KursTrackId): number {
  const masalaCount = getActiveKursLessons({ trackId, tur: "masala" }).length;
  const nazoratCount = getActiveKursLessons({ trackId, tur: "nazorat" }).length;
  return masalaCount + nazoratCount;
}

export function buildKursTracksHomePayload(
  allowedTracks: KursTrackId[],
  greetingPrefix = "",
  options?: { showStatsButton?: boolean }
): MenuMessagePayload {
  const keyboard: Array<Array<{ text: string; callback_data: string }>> = [];

  for (const trackId of allowedTracks) {
    const meta = getKursTrackMeta(trackId);
    const activeCount = getActiveKursLessons({ trackId }).length;
    const icon = TRACK_ICON[trackId] || "📚";
    const countSuffix = activeCount > 0 ? ` (${activeCount} ta)` : "";
    keyboard.push([
      {
        text: `${icon} ${meta.shortTitle}${countSuffix}`,
        callback_data: `m:k:trk:${trackId}`,
      },
    ]);
  }
  if (options?.showStatsButton) {
    keyboard.push([STATS_BUTTON]);
  }

  const bodyText =
    `📚 <b>Sizning kurslaringiz</b>\n\n` +
    `Qaysi kurs bo‘limidan test yechmoqchisiz?`;

  return {
    text: greetingPrefix ? `${greetingPrefix}\n\n${bodyText}` : bodyText,
    reply_markup: { inline_keyboard: keyboard },
  };
}

export function buildKursTrackCategoriesPayload(
  trackId: KursTrackId,
  greetingPrefix = "",
  hasBackToTracks = false,
  options?: { showStatsButton?: boolean }
): MenuMessagePayload {
  const meta = getKursTrackMeta(trackId);
  const darsCount = getActiveKursLessons({ trackId, tur: "dars" }).length;
  const masalaCount = getActiveKursLessons({ trackId, tur: "masala" }).length;
  const nazoratCount = getActiveKursLessons({ trackId, tur: "nazorat" }).length;

  const keyboard: Array<Array<{ text: string; callback_data: string }>> = [];

  if (darsCount > 0) {
    keyboard.push([
      {
        text: `📖 Dars testlari (${darsCount} ta)`,
        callback_data: `m:k:lst:${trackId}:dars:0`,
      },
    ]);
  }
  if (masalaCount > 0) {
    keyboard.push([
      {
        text: `🧮 Masala to‘plamlari (${masalaCount} ta)`,
        callback_data: `m:k:lst:${trackId}:masala:0`,
      },
    ]);
  }
  if (nazoratCount > 0) {
    keyboard.push([
      {
        text: `📝 Nazorat testlari (${nazoratCount} ta)`,
        callback_data: `m:k:lst:${trackId}:nazorat:0`,
      },
    ]);
  }
  if (hasBackToTracks) {
    keyboard.push([{ text: "⬅️ Kurslar ro‘yxati", callback_data: "m:k:home" }]);
  }
  if (options?.showStatsButton) {
    keyboard.push([STATS_BUTTON]);
  }

  const totalCategoryItems = darsCount + masalaCount + nazoratCount;
  const bodyText =
    totalCategoryItems === 0
      ? `📚 <b>«${meta.title}» — testlar</b>\n\nHozircha testlar yuklanmagan.`
      : `📚 <b>«${meta.title}»</b>\n\nTest turini tanlang:`;

  return {
    text: greetingPrefix ? `${greetingPrefix}\n\n${bodyText}` : bodyText,
    reply_markup: { inline_keyboard: keyboard },
  };
}

export function buildKursMenuPayload(
  page = 0,
  greetingPrefix = "",
  options?: {
    trackId?: KursTrackId;
    tur?: KursContentType;
    hasBackToCategories?: boolean;
    hasBackToTracks?: boolean;
    showStatsButton?: boolean;
  }
): MenuMessagePayload {
  const trackId = options?.trackId ?? "k0_ch1";
  const tur = options?.tur ?? "dars";
  const useLegacyCallbacks =
    trackId === "k0_ch1" &&
    tur === "dars" &&
    !options?.hasBackToCategories &&
    !options?.hasBackToTracks;

  const lessons = getActiveKursLessons({ trackId, tur });
  const totalPages = Math.max(1, Math.ceil(lessons.length / PAGE_SIZE));
  const safePage = Math.min(Math.max(0, page), totalPages - 1);
  const slice = lessons.slice(safePage * PAGE_SIZE, (safePage + 1) * PAGE_SIZE);

  const keyboard: Array<Array<{ text: string; callback_data: string }>> = [];
  for (const l of slice) {
    const label =
      tur === "dars" ? `${l.dars}-dars: ${l.mavzu}` : `${l.dars}. ${l.mavzu}`;
    keyboard.push([
      {
        text: label.length > 60 ? `${label.slice(0, 57)}...` : label,
        callback_data: useLegacyCallbacks ? `m:k:d:${l.dars}` : `m:k:itm:${l.quizId}:${safePage}`,
      },
    ]);
  }

  if (totalPages > 1) {
    const navRow: Array<{ text: string; callback_data: string }> = [];
    if (safePage > 0) {
      navRow.push({
        text: "⬅️ Oldingi",
        callback_data: useLegacyCallbacks
          ? `m:k:p:${safePage - 1}`
          : `m:k:lst:${trackId}:${tur}:${safePage - 1}`,
      });
    }
    if (safePage < totalPages - 1) {
      navRow.push({
        text: "Keyingi ➡️",
        callback_data: useLegacyCallbacks
          ? `m:k:p:${safePage + 1}`
          : `m:k:lst:${trackId}:${tur}:${safePage + 1}`,
      });
    }
    if (navRow.length > 0) {
      keyboard.push(navRow);
    }
  }

  if (options?.hasBackToCategories) {
    keyboard.push([{ text: "⬅️ Bo‘lim turlari", callback_data: `m:k:trk:${trackId}` }]);
  } else if (options?.hasBackToTracks) {
    keyboard.push([{ text: "⬅️ Kurslar ro‘yxati", callback_data: "m:k:home" }]);
  }
  if (options?.showStatsButton) {
    keyboard.push([STATS_BUTTON]);
  }

  const meta = getKursTrackMeta(trackId);
  const turInfo = TUR_LABELS[tur];
  const headerTitle =
    trackId === "k0_ch1" && tur === "dars"
      ? `📚 <b>«Kimyo 0 dan» — testlar</b>`
      : `${turInfo.icon} <b>«${meta.shortTitle}» — ${turInfo.plural}</b>`;

  const bodyText =
    lessons.length === 0
      ? `${headerTitle}\n\nHozircha testlar yuklanmagan.`
      : `${headerTitle}\n\nKerakli testni tanlang:`;

  return {
    text: greetingPrefix ? `${greetingPrefix}\n\n${bodyText}` : bodyText,
    reply_markup: { inline_keyboard: keyboard },
  };
}

export function buildKursEntryPayload(
  allowedTracks: KursTrackId[],
  greetingPrefix = "",
  settings?: Awaited<ReturnType<typeof getBotSettings>>,
  options?: { showStatsButton?: boolean }
): MenuMessagePayload {
  const safeTracks: KursTrackId[] = allowedTracks.length > 0 ? allowedTracks : ["k0_ch1"];
  const enabledTracks = settings
    ? safeTracks.filter((id) => getTrackEffectiveSettings(settings, id).enabled)
    : safeTracks;

  if (settings && enabledTracks.length === 0) {
    const disabledTitle = getKursTrackMeta(safeTracks[0]).title;
    return {
      text: greetingPrefix
        ? `${greetingPrefix}\n\n⏸ «${escapeHtml(disabledTitle)}» bo‘limi testlari hozircha vaqtincha yopiq.`
        : `⏸ «${escapeHtml(disabledTitle)}» bo‘limi testlari hozircha vaqtincha yopiq.`,
      reply_markup: { inline_keyboard: [] },
    };
  }

  if (enabledTracks.length > 1) {
    return buildKursTracksHomePayload(enabledTracks, greetingPrefix, options);
  }

  const onlyTrack = enabledTracks[0];
  if (trackExtraTypesCount(onlyTrack) > 0) {
    return buildKursTrackCategoriesPayload(onlyTrack, greetingPrefix, false, options);
  }

  return buildKursMenuPayload(0, greetingPrefix, {
    trackId: onlyTrack,
    tur: "dars",
    showStatsButton: options?.showStatsButton,
  });
}

export function buildKursItemConfirmPayload(
  lesson: LoadedKursLesson,
  timeLimitSeconds?: number,
  backCallbackData?: string
): MenuMessagePayload | null {
  if (!lesson.quiz || lesson.testlarSoni === 0) {
    return null;
  }

  const useLegacy = lesson.trackId === "k0_ch1" && lesson.tur === "dars" && !backCallbackData;
  const timeSec = timeLimitSeconds ?? lesson.quiz.questions[0]?.timeLimitSeconds ?? 25;
  const meta = getKursTrackMeta(lesson.trackId);
  const turInfo = TUR_LABELS[lesson.tur];
  const titleLine =
    lesson.tur === "dars"
      ? `📚 <b>${lesson.dars}-dars: ${escapeHtml(lesson.mavzu)}</b>`
      : `${turInfo.icon} <b>${escapeHtml(lesson.mavzu)}</b>`;
  const detailLine =
    lesson.tur === "dars"
      ? `🧪 ${lesson.dars}-dars bo‘yicha test: ${lesson.testlarSoni} savol, har biriga ${timeSec} soniya`
      : `📘 ${meta.shortTitle} · ${lesson.testlarSoni} savol · ⏱ ${timeSec} soniya`;

  const goCallback = useLegacy ? `m:k:go:${lesson.dars}` : `m:k:run:${lesson.quizId}`;
  const backCallback =
    backCallbackData ||
    (useLegacy ? "m:k:list" : `m:k:lst:${lesson.trackId}:${lesson.tur}:0`);

  return {
    text: `${titleLine}\n\n${detailLine}`,
    reply_markup: {
      inline_keyboard: [
        [
          { text: "▶️ Boshlash", callback_data: goCallback },
          { text: "⬅️ Orqaga", callback_data: backCallback },
        ],
      ],
    },
  };
}

export function buildKursConfirmPayload(
  darsNum: number,
  timeLimitSeconds?: number
): MenuMessagePayload | null {
  const lesson = getKursLessonByNumber(darsNum, "k0_ch1", "dars");
  if (!lesson || !lesson.quiz || lesson.testlarSoni === 0) {
    return null;
  }
  return buildKursItemConfirmPayload(lesson, timeLimitSeconds);
}

export const quizCodesButton = { text: "📢 Test kodlari", url: "https://t.me/jdaquizkod" };

export function buildQuizCodesPayload(greetingPrefix = "") {
  const text = "Test kodlarini @jdaquizkod kanalidan oling.";
  return {
    text: greetingPrefix ? `${greetingPrefix}\n\n${text}` : text,
    reply_markup: { inline_keyboard: [[quizCodesButton]] },
  };
}

async function ensureTrackEnabledOrRedirect(
  ctx: Context,
  shell: Extract<Awaited<ReturnType<typeof resolveTrackShell>>, { shell: "kurs" }>,
  settings: Awaited<ReturnType<typeof getBotSettings>>,
  showStatsButton: boolean
): Promise<boolean> {
  if (getTrackEffectiveSettings(settings, shell.trackId).enabled) {
    return true;
  }
  const enabledTracks = shell.allowedTracks.filter(
    (id) => getTrackEffectiveSettings(settings, id).enabled
  );
  if (enabledTracks.length > 0) {
    await editOrReplyMenu(
      ctx,
      buildKursEntryPayload(shell.allowedTracks, "", settings, { showStatsButton })
    );
    return false;
  }
  await ctx.answerCallbackQuery({
    text: `⏸ «${getKursTrackMeta(shell.trackId).title}» bo‘limi testlari vaqtincha yopiq.`,
    show_alert: true,
  });
  return false;
}

export async function handleMenuCallback(ctx: Context): Promise<void> {
  const data = ctx.callbackQuery?.data || "";
  if (!data.startsWith("m:")) return;

  if (data.startsWith("m:s:")) {
    await handleStatsCallback(ctx);
    return;
  }

  const chatId = ctx.chat?.id;
  if (!chatId) {
    await ctx.answerCallbackQuery().catch(() => {});
    return;
  }

  const showStatsButton = ctx.chat?.type === "private";

  // Har callback kelganda qobiqni qayta tekshiramiz!
  const shell = await resolveTrackShell(ctx);
  if (shell.shell === "yopiq") {
    if (shell.reason === "group_disabled") {
      await replyGroupDisabledOnce(ctx);
    } else {
      await replyPrivateNotParticipant(ctx, shell.reason);
    }
    return;
  }

  // Kurs menyusi callbacklari: m:k:...
  if (data.startsWith("m:k:")) {
    if (shell.shell !== "kurs") {
      await ctx.answerCallbackQuery({
        text: "⚠️ Bu menyu faqat yopiq kurslar uchun.",
        show_alert: true,
      });
      return;
    }

    if (data === "m:k:home" || data === "m:k:home:new") {
      const settings = await getBotSettings();
      const payload = buildKursEntryPayload(shell.allowedTracks, "", settings, { showStatsButton });
      if (shouldPreservePreviousMessage(ctx, data)) {
        await ctx.answerCallbackQuery().catch(() => {});
        await ctx.reply(payload.text, {
          parse_mode: "HTML",
          reply_markup: payload.reply_markup,
        });
      } else {
        await editOrReplyMenu(ctx, payload);
      }
      return;
    }

    if (data === "m:k:list:new" || data === "m:k:list") {
      const settings = await getBotSettings();
      const preserveMessage = shouldPreservePreviousMessage(ctx, data);
      if (preserveMessage) {
        const payload = buildKursEntryPayload(shell.allowedTracks, "", settings, { showStatsButton });
        await ctx.answerCallbackQuery().catch(() => {});
        await ctx.reply(payload.text, {
          parse_mode: "HTML",
          reply_markup: payload.reply_markup,
        });
        return;
      }

      if (!(await ensureTrackEnabledOrRedirect(ctx, shell, settings, showStatsButton))) {
        return;
      }

      // Menyu ichidagi eski "⬅️ Orqaga" (m:k:list) joriy trackning darslariga qaytadi
      const hasExtraCategories = trackExtraTypesCount(shell.trackId) > 0;
      const enabledCount = shell.allowedTracks.filter(
        (id) => getTrackEffectiveSettings(settings, id).enabled
      ).length;
      const payload = buildKursMenuPayload(0, "", {
        trackId: shell.trackId,
        tur: "dars",
        hasBackToCategories: hasExtraCategories,
        hasBackToTracks: !hasExtraCategories && enabledCount > 1,
        showStatsButton,
      });
      await editOrReplyMenu(ctx, payload);
      return;
    }

    if (data.startsWith("m:k:trk:")) {
      const trackIdRaw = data.slice("m:k:trk:".length);
      if (!isValidKursTrackId(trackIdRaw) || !shell.allowedTracks.includes(trackIdRaw)) {
        await ctx.answerCallbackQuery({
          text: "⚠️ Sizda ushbu kurs bo‘limiga ruxsat yo‘q.",
          show_alert: true,
        });
        return;
      }
      const settings = await getBotSettings();
      if (!getTrackEffectiveSettings(settings, trackIdRaw).enabled) {
        await ctx.answerCallbackQuery({
          text: `⏸ «${getKursTrackMeta(trackIdRaw).title}» bo‘limi testlari vaqtincha yopiq.`,
          show_alert: true,
        });
        return;
      }

      const enabledCount = shell.allowedTracks.filter(
        (id) => getTrackEffectiveSettings(settings, id).enabled
      ).length;
      const hasBackToTracks = enabledCount > 1;
      const payload =
        trackExtraTypesCount(trackIdRaw) > 0
          ? buildKursTrackCategoriesPayload(trackIdRaw, "", hasBackToTracks, { showStatsButton })
          : buildKursMenuPayload(0, "", {
              trackId: trackIdRaw,
              tur: "dars",
              hasBackToTracks,
              showStatsButton,
            });
      await editOrReplyMenu(ctx, payload);
      return;
    }

    if (data.startsWith("m:k:lst:")) {
      const parts = data.slice("m:k:lst:".length).split(":");
      const trackRaw = parts[0];
      const turRaw = parts[1];
      const page = Number(parts[2] ?? 0) || 0;

      if (
        !isValidKursTrackId(trackRaw) ||
        !isValidKursContentType(turRaw) ||
        !shell.allowedTracks.includes(trackRaw)
      ) {
        await ctx.answerCallbackQuery({
          text: "⚠️ Sizda ushbu kurs bo‘limiga ruxsat yo‘q.",
          show_alert: true,
        });
        return;
      }
      const settings = await getBotSettings();
      if (!getTrackEffectiveSettings(settings, trackRaw).enabled) {
        await ctx.answerCallbackQuery({
          text: `⏸ «${getKursTrackMeta(trackRaw).title}» bo‘limi testlari vaqtincha yopiq.`,
          show_alert: true,
        });
        return;
      }

      const enabledCount = shell.allowedTracks.filter(
        (id) => getTrackEffectiveSettings(settings, id).enabled
      ).length;
      const hasExtraCategories = trackExtraTypesCount(trackRaw) > 0;
      const payload = buildKursMenuPayload(page, "", {
        trackId: trackRaw,
        tur: turRaw,
        hasBackToCategories: hasExtraCategories,
        hasBackToTracks: !hasExtraCategories && enabledCount > 1,
        showStatsButton,
      });
      await editOrReplyMenu(ctx, payload);
      return;
    }

    if (data.startsWith("m:k:p:")) {
      const page = Number(data.slice("m:k:p:".length)) || 0;
      const settings = await getBotSettings();
      if (!(await ensureTrackEnabledOrRedirect(ctx, shell, settings, showStatsButton))) {
        return;
      }
      const hasExtraCategories = trackExtraTypesCount(shell.trackId) > 0;
      const enabledCount = shell.allowedTracks.filter(
        (id) => getTrackEffectiveSettings(settings, id).enabled
      ).length;
      await editOrReplyMenu(
        ctx,
        buildKursMenuPayload(page, "", {
          trackId: shell.trackId,
          tur: "dars",
          hasBackToCategories: hasExtraCategories,
          hasBackToTracks: !hasExtraCategories && enabledCount > 1,
          showStatsButton,
        })
      );
      return;
    }

    if (data.startsWith("m:k:itm:")) {
      const itmParts = data.slice("m:k:itm:".length).split(":");
      const rawQuizId = itmParts[0];
      const fromPage = Math.max(0, Number(itmParts[1] ?? 0) || 0);
      const parsed = parseKursQuizId(rawQuizId);
      const lesson = parsed ? getKursItemByQuizId(parsed.quizId) : undefined;
      if (!parsed || !lesson) {
        await ctx.answerCallbackQuery({
          text: "⚠️ Ushbu test topilmadi.",
          show_alert: true,
        });
        return;
      }
      if (!shell.allowedTracks.includes(parsed.trackId)) {
        await ctx.answerCallbackQuery({
          text: "⚠️ Sizda ushbu kurs bo‘limiga ruxsat yo‘q.",
          show_alert: true,
        });
        return;
      }
      const settings = await getBotSettings();
      const trackCfg = getTrackEffectiveSettings(settings, parsed.trackId);
      if (!trackCfg.enabled) {
        await ctx.answerCallbackQuery({
          text: `⏸ «${getKursTrackMeta(parsed.trackId).title}» bo‘limi testlari vaqtincha yopiq.`,
          show_alert: true,
        });
        return;
      }
      const backCb = `m:k:lst:${parsed.trackId}:${parsed.tur}:${fromPage}`;
      const payload = buildKursItemConfirmPayload(lesson, trackCfg.questionTimeSeconds, backCb);
      if (!payload) {
        await ctx.answerCallbackQuery({
          text: "⚠️ Ushbu test hozircha faol emas.",
          show_alert: true,
        });
        return;
      }
      await editOrReplyMenu(ctx, payload);
      return;
    }

    if (data.startsWith("m:k:d:")) {
      const darsNum = Number(data.slice("m:k:d:".length));
      const settings = await getBotSettings();
      const trackCfg = getTrackEffectiveSettings(settings, shell.trackId);
      if (!(await ensureTrackEnabledOrRedirect(ctx, shell, settings, showStatsButton))) {
        return;
      }
      const payload =
        shell.trackId === "k0_ch1"
          ? buildKursConfirmPayload(darsNum, trackCfg.questionTimeSeconds)
          : (() => {
              const l = getKursLessonByNumber(darsNum, shell.trackId, "dars");
              return l
                ? buildKursItemConfirmPayload(
                    l,
                    trackCfg.questionTimeSeconds,
                    `m:k:lst:${shell.trackId}:dars:0`
                  )
                : null;
            })();
      if (!payload) {
        await ctx.answerCallbackQuery({
          text: "⚠️ Ushbu dars testi topilmadi.",
          show_alert: true,
        });
        return;
      }
      await editOrReplyMenu(ctx, payload);
      return;
    }

    if (data.startsWith("m:k:run:")) {
      const quizId = data.slice("m:k:run:".length);
      await startQuizById(ctx, quizId, { fromCallback: true });
      return;
    }

    if (data.startsWith("m:k:go:")) {
      const darsNum = Number(data.slice("m:k:go:".length));
      const quizId = formatKursQuizId(darsNum, shell.trackId, "dars");
      await startQuizById(ctx, quizId, { fromCallback: true });
      return;
    }
  }

  // Avval yuborilgan asosiy menyu tugmalari kanal havolasini ochishga yo‘naltiradi.
  if (data.startsWith("m:a:")) {
    if (shell.shell === "asosiy") {
      await editOrReplyMenu(ctx, buildQuizCodesPayload());
    } else {
      await ctx.answerCallbackQuery({ text: "Kurs testlarini darslar ro‘yxatidan tanlang." });
    }
  }
}
