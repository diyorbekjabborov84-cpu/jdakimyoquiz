import { Context } from "grammy";
import { allQuizzes, getQuizById } from "../../quiz/questions.js";
import { Quiz } from "../../quiz/types.js";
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
  filterUnlockedKursLessons,
  isKursQuizUnlocked,
  resolveTrackShell,
  replyGroupDisabledOnce,
  replyPrivateNotParticipant,
  TrackAccessRestrictions,
} from "../../shell/shell.js";
import { getUserSolvedStatusMap, UserSolvedQuizBadge } from "../../kurs/progressService.js";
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

function getUnlockedActiveKursLessons(
  filter?: { trackId?: KursTrackId; tur?: KursContentType },
  allowedQuizIdsByTrack?: TrackAccessRestrictions
): LoadedKursLesson[] {
  return filterUnlockedKursLessons(getActiveKursLessons(filter), allowedQuizIdsByTrack);
}

function trackExtraTypesCount(
  trackId: KursTrackId,
  allowedQuizIdsByTrack?: TrackAccessRestrictions
): number {
  const masalaCount = getUnlockedActiveKursLessons({ trackId, tur: "masala" }, allowedQuizIdsByTrack).length;
  const nazoratCount = getUnlockedActiveKursLessons({ trackId, tur: "nazorat" }, allowedQuizIdsByTrack).length;
  return masalaCount + nazoratCount;
}

export function buildKursTracksHomePayload(
  allowedTracks: KursTrackId[],
  greetingPrefix = "",
  options?: {
    showStatsButton?: boolean;
    hasPublicPrivateAccess?: boolean;
    allowedQuizIdsByTrack?: TrackAccessRestrictions;
  }
): MenuMessagePayload {
  const keyboard: Array<Array<{ text: string; callback_data: string }>> = [];

  for (const trackId of allowedTracks) {
    const meta = getKursTrackMeta(trackId);
    const activeCount = getUnlockedActiveKursLessons(
      { trackId },
      options?.allowedQuizIdsByTrack
    ).length;
    const icon = TRACK_ICON[trackId] || "📚";
    const countSuffix = activeCount > 0 ? ` (${activeCount} ta)` : "";
    keyboard.push([
      {
        text: `${icon} ${meta.shortTitle}${countSuffix}`,
        callback_data: `m:k:trk:${trackId}`,
      },
    ]);
  }
  if (options?.hasPublicPrivateAccess) {
    keyboard.push([
      { text: `🧪 Ommaviy testlar (${allQuizzes.length} ta)`, callback_data: "m:a:home" },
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
  options?: {
    showStatsButton?: boolean;
    hasPublicPrivateAccess?: boolean;
    allowedQuizIdsByTrack?: TrackAccessRestrictions;
    cohortLabel?: string | null;
  }
): MenuMessagePayload {
  const meta = getKursTrackMeta(trackId);
  const darsCount = getUnlockedActiveKursLessons(
    { trackId, tur: "dars" },
    options?.allowedQuizIdsByTrack
  ).length;
  const masalaCount = getUnlockedActiveKursLessons(
    { trackId, tur: "masala" },
    options?.allowedQuizIdsByTrack
  ).length;
  const nazoratCount = getUnlockedActiveKursLessons(
    { trackId, tur: "nazorat" },
    options?.allowedQuizIdsByTrack
  ).length;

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
  if (options?.hasPublicPrivateAccess) {
    keyboard.push([
      { text: `🧪 Ommaviy testlar (${allQuizzes.length} ta)`, callback_data: "m:a:home" },
    ]);
  }
  if (options?.showStatsButton) {
    keyboard.push([STATS_BUTTON]);
  }

  const totalCategoryItems = darsCount + masalaCount + nazoratCount;
  const totalInRepo = getActiveKursLessons({ trackId }).length;
  const cohortLine = options?.cohortLabel
    ? `\n📍 <i>Oqim: ${escapeHtml(options.cohortLabel)}</i>`
    : "";
  const bodyText =
    totalCategoryItems === 0
      ? totalInRepo > 0 && options?.allowedQuizIdsByTrack?.[trackId] !== undefined
        ? `📚 <b>«${meta.title}» — testlar</b>${cohortLine}\n\n🔒 Hozircha bu guruh uchun testlar ochilmagan.`
        : `📚 <b>«${meta.title}» — testlar</b>${cohortLine}\n\nHozircha testlar yuklanmagan.`
      : `📚 <b>«${meta.title}»</b>${cohortLine}\n\nTest turini tanlang:`;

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
    hasPublicPrivateAccess?: boolean;
    allowedQuizIdsByTrack?: TrackAccessRestrictions;
    cohortLabel?: string | null;
    solvedMap?: Map<string, UserSolvedQuizBadge>;
  }
): MenuMessagePayload {
  const trackId = options?.trackId ?? "k0_ch1";
  const tur = options?.tur ?? "dars";
  const useLegacyCallbacks =
    trackId === "k0_ch1" &&
    tur === "dars" &&
    !options?.hasBackToCategories &&
    !options?.hasBackToTracks;

  const lessons = getUnlockedActiveKursLessons({ trackId, tur }, options?.allowedQuizIdsByTrack);
  const totalPages = Math.max(1, Math.ceil(lessons.length / PAGE_SIZE));
  const safePage = Math.min(Math.max(0, page), totalPages - 1);
  const slice = lessons.slice(safePage * PAGE_SIZE, (safePage + 1) * PAGE_SIZE);

  const keyboard: Array<Array<{ text: string; callback_data: string }>> = [];
  for (const l of slice) {
    const baseLabel =
      tur === "dars" ? `${l.dars}-dars: ${l.mavzu}` : `${l.dars}. ${l.mavzu}`;
    let label = baseLabel;
    if (options?.solvedMap) {
      const st = options.solvedMap.get(l.quizId);
      if (st) {
        const icon = st.passed ? "✅" : "🟡";
        const suffix = ` (${st.bestPercentage}%)`;
        const maxBase = Math.max(20, 60 - suffix.length - 3);
        const trimmedBase =
          baseLabel.length > maxBase ? `${baseLabel.slice(0, maxBase - 3)}...` : baseLabel;
        label = `${icon} ${trimmedBase}${suffix}`;
      } else {
        const trimmedBase = baseLabel.length > 56 ? `${baseLabel.slice(0, 53)}...` : baseLabel;
        label = `⬜ ${trimmedBase}`;
      }
    } else if (label.length > 60) {
      label = `${label.slice(0, 57)}...`;
    }
    keyboard.push([
      {
        text: label,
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
  if (options?.hasPublicPrivateAccess) {
    keyboard.push([
      { text: `🧪 Ommaviy testlar (${allQuizzes.length} ta)`, callback_data: "m:a:home" },
    ]);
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
  const cohortLine = options?.cohortLabel
    ? `\n📍 <i>Oqim: ${escapeHtml(options.cohortLabel)} · Ochiq: ${lessons.length} ta</i>`
    : "";
  const totalInRepo = getActiveKursLessons({ trackId, tur }).length;

  const bodyText =
    lessons.length === 0
      ? totalInRepo > 0 && options?.allowedQuizIdsByTrack?.[trackId] !== undefined
        ? `${headerTitle}${cohortLine}\n\n🔒 Hozircha bu guruh uchun testlar ochilmagan.`
        : `${headerTitle}${cohortLine}\n\nHozircha testlar yuklanmagan.`
      : `${headerTitle}${cohortLine}\n\nKerakli testni tanlang:`;

  return {
    text: greetingPrefix ? `${greetingPrefix}\n\n${bodyText}` : bodyText,
    reply_markup: { inline_keyboard: keyboard },
  };
}

export function buildKursEntryPayload(
  allowedTracks: KursTrackId[],
  greetingPrefix = "",
  settings?: Awaited<ReturnType<typeof getBotSettings>>,
  options?: {
    showStatsButton?: boolean;
    hasPublicPrivateAccess?: boolean;
    allowedQuizIdsByTrack?: TrackAccessRestrictions;
    cohortLabel?: string | null;
    solvedMap?: Map<string, UserSolvedQuizBadge>;
  }
): MenuMessagePayload {
  const safeTracks: KursTrackId[] = allowedTracks.length > 0 ? allowedTracks : ["k0_ch1"];
  const enabledTracks = settings
    ? safeTracks.filter((id) => getTrackEffectiveSettings(settings, id).enabled)
    : safeTracks;

  if (settings && enabledTracks.length === 0) {
    const disabledTitle = getKursTrackMeta(safeTracks[0]).title;
    const inline_keyboard = options?.hasPublicPrivateAccess
      ? [[{ text: `🧪 Ommaviy testlar (${allQuizzes.length} ta)`, callback_data: "m:a:home" }]]
      : [];
    return {
      text: greetingPrefix
        ? `${greetingPrefix}\n\n⏸ «${escapeHtml(disabledTitle)}» bo‘limi testlari hozircha vaqtincha yopiq.`
        : `⏸ «${escapeHtml(disabledTitle)}» bo‘limi testlari hozircha vaqtincha yopiq.`,
      reply_markup: { inline_keyboard },
    };
  }

  if (enabledTracks.length > 1) {
    return buildKursTracksHomePayload(enabledTracks, greetingPrefix, options);
  }

  const onlyTrack = enabledTracks[0];
  if (trackExtraTypesCount(onlyTrack, options?.allowedQuizIdsByTrack) > 0) {
    return buildKursTrackCategoriesPayload(onlyTrack, greetingPrefix, false, options);
  }

  return buildKursMenuPayload(0, greetingPrefix, {
    trackId: onlyTrack,
    tur: "dars",
    showStatsButton: options?.showStatsButton,
    hasPublicPrivateAccess: options?.hasPublicPrivateAccess,
    allowedQuizIdsByTrack: options?.allowedQuizIdsByTrack,
    cohortLabel: options?.cohortLabel,
    solvedMap: options?.solvedMap,
  });
}

export function buildKursItemConfirmPayload(
  lesson: LoadedKursLesson,
  timeLimitSeconds?: number,
  backCallbackData?: string,
  options?: {
    solvedBadge?: UserSolvedQuizBadge;
    fromPage?: number;
  }
): MenuMessagePayload | null {
  if (!lesson.quiz || lesson.testlarSoni === 0 || lesson.faol === false) {
    return null;
  }

  const useLegacy = lesson.trackId === "k0_ch1" && lesson.tur === "dars" && !backCallbackData;
  const timeSec = timeLimitSeconds ?? lesson.quiz.questions[0]?.timeLimitSeconds ?? 25;
  const passPct = lesson.otishChegarasiFoiz || 75;
  const meta = getKursTrackMeta(lesson.trackId);
  const turInfo = TUR_LABELS[lesson.tur];
  const titleLine =
    lesson.tur === "dars"
      ? `📚 <b>${lesson.dars}-dars: ${escapeHtml(lesson.mavzu)}</b>`
      : `${turInfo.icon} <b>${escapeHtml(lesson.mavzu)}</b>`;
  const detailLine =
    lesson.tur === "dars"
      ? `🧪 ${lesson.dars}-dars bo‘yicha test: ${lesson.testlarSoni} savol, har biriga ${timeSec} soniya\n🎯 O‘tish chegarasi: <b>${passPct}%</b>`
      : `📘 ${meta.shortTitle} · ${lesson.testlarSoni} savol · ⏱ ${timeSec} soniya · 🎯 ${passPct}%`;
  const solvedLine = options?.solvedBadge
    ? `\n🏅 Sizning eng yaxshi natijangiz: <b>${options.solvedBadge.bestPercentage}%</b> (${options.solvedBadge.passed ? "✅ o‘tilgan" : "🟡 qayta ishlash tavsiya etiladi"})`
    : "";

  const goCallback = useLegacy ? `m:k:go:${lesson.dars}` : `m:k:run:${lesson.quizId}`;
  const backCallback =
    backCallbackData ||
    (useLegacy ? "m:k:list" : `m:k:lst:${lesson.trackId}:${lesson.tur}:0`);

  const keyboard: Array<Array<{ text: string; callback_data: string }>> = [
    [
      { text: "▶️ Boshlash", callback_data: goCallback },
      { text: "⬅️ Orqaga", callback_data: backCallback },
    ],
  ];

  if (lesson.mashqlarSoni > 0 && lesson.mashqlar?.length > 0) {
    const pageNum = Math.max(0, Number(options?.fromPage ?? 0) || 0);
    keyboard.push([
      {
        text: `📝 Mustaqil mashqlar (${lesson.mashqlarSoni} ta)`,
        callback_data: `m:k:msh:${lesson.quizId}:${pageNum}`,
      },
    ]);
  }

  return {
    text: `${titleLine}\n\n${detailLine}${solvedLine}`,
    reply_markup: {
      inline_keyboard: keyboard,
    },
  };
}

const MASHQ_PAGE_SIZE = 8;

export function buildKursMashqlarPayload(
  lesson: LoadedKursLesson,
  fromPage = 0,
  mashqPage = 0
): MenuMessagePayload | null {
  if (!lesson.mashqlar || lesson.mashqlar.length === 0 || lesson.faol === false) {
    return null;
  }

  const totalItems = lesson.mashqlar.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / MASHQ_PAGE_SIZE));
  const safeMashqPage = Math.min(Math.max(0, mashqPage), totalPages - 1);
  const startIdx = safeMashqPage * MASHQ_PAGE_SIZE;
  const pageItems = lesson.mashqlar.slice(startIdx, startIdx + MASHQ_PAGE_SIZE);

  const headerPrefix =
    lesson.tur === "dars"
      ? `${lesson.dars}-dars: ${escapeHtml(lesson.mavzu)}`
      : escapeHtml(lesson.mavzu);
  const pageIndicator = totalPages > 1 ? ` (${safeMashqPage + 1}/${totalPages})` : "";

  const lines: string[] = [
    `📝 <b>${headerPrefix} — Mustaqil mashqlar${pageIndicator}</b>`,
    "<i>(Ochiq savollar — daftaringizda mustaqil ishlab ko‘ring)</i>",
    "",
  ];

  let currentLen = lines.join("\n").length;
  for (let i = 0; i < pageItems.length; i++) {
    const m = pageItems[i];
    const cleanSavol = m.savol.length > 420 ? `${m.savol.slice(0, 417).trimEnd()}...` : m.savol;
    const itemLine = `<b>${startIdx + i + 1}.</b> ${escapeHtml(cleanSavol)}`;
    if (currentLen + 1 + itemLine.length > 3750) {
      lines.push("<i>…(davomi keyingi sahifada)</i>");
      break;
    }
    lines.push(itemLine);
    currentLen += 1 + itemLine.length;
  }

  const safeFromPage = Math.max(0, fromPage);
  const backToItemCb = `m:k:itm:${lesson.quizId}:${safeFromPage}`;
  const keyboard: Array<Array<{ text: string; callback_data: string }>> = [];

  if (totalPages > 1) {
    const navRow: Array<{ text: string; callback_data: string }> = [];
    if (safeMashqPage > 0) {
      navRow.push({
        text: "⬅️ Oldingi",
        callback_data: `m:k:msh:${lesson.quizId}:${safeFromPage}:${safeMashqPage - 1}`,
      });
    }
    if (safeMashqPage < totalPages - 1) {
      navRow.push({
        text: "Keyingi ➡️",
        callback_data: `m:k:msh:${lesson.quizId}:${safeFromPage}:${safeMashqPage + 1}`,
      });
    }
    if (navRow.length > 0) {
      keyboard.push(navRow);
    }
  }

  const actionRow: Array<{ text: string; callback_data: string }> = [];
  if (lesson.quiz && lesson.testlarSoni > 0) {
    actionRow.push({ text: "▶️ Testni boshlash", callback_data: `m:k:run:${lesson.quizId}` });
  }
  actionRow.push({ text: "⬅️ Orqaga", callback_data: backToItemCb });
  keyboard.push(actionRow);

  return {
    text: lines.join("\n"),
    reply_markup: {
      inline_keyboard: keyboard,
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

const PUBLIC_BOLIM_ORDER = [
  "kolloid",
  "organik",
  "kimyo_8",
  "kimyo_9",
  "rus_tili",
  "tarix",
  "dinshunoslik",
  "boshqalar",
] as const;

const PUBLIC_BOLIM_LABELS: Record<string, string> = {
  kolloid: "🧫 Kolloid kimyo",
  organik: "🧪 Organik kimyo",
  kimyo_8: "⚗️ 8-sinf kimyo",
  kimyo_9: "🔬 9-sinf kimyo",
  rus_tili: "🇷🇺 Rus tili",
  tarix: "🏛 Tarix",
  dinshunoslik: "📖 Dinshunoslik",
  boshqalar: "📦 Boshqalar",
};

function getPublicBolimLabel(bolim: string): string {
  return PUBLIC_BOLIM_LABELS[bolim] || `📚 ${bolim}`;
}

function getPublicBolimEntries(): Array<{ bolim: string; label: string; count: number }> {
  const counts = new Map<string, number>();
  for (const quiz of allQuizzes) {
    const key = quiz.bolim || "boshqalar";
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const orderedKeys: string[] = [];
  for (const key of PUBLIC_BOLIM_ORDER) {
    if (counts.has(key)) orderedKeys.push(key);
  }
  for (const key of counts.keys()) {
    if (!orderedKeys.includes(key)) orderedKeys.push(key);
  }
  return orderedKeys.map((bolim) => ({
    bolim,
    label: getPublicBolimLabel(bolim),
    count: counts.get(bolim) ?? 0,
  }));
}

function formatExpiryUz(expiresAt?: string | null): string | null {
  if (!expiresAt) return null;
  const parsed = Date.parse(expiresAt);
  if (!Number.isFinite(parsed)) return null;
  const d = new Date(parsed);
  const dd = String(d.getUTCDate()).padStart(2, "0");
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  const yyyy = d.getUTCFullYear();
  return `${dd}.${mm}.${yyyy}`;
}

export function buildAsosiyMenuPayload(options?: {
  greetingPrefix?: string;
  hasKursAccess?: boolean;
  expiresAt?: string | null;
}): MenuMessagePayload {
  const entries = getPublicBolimEntries();
  const keyboard: Array<Array<{ text: string; callback_data: string }>> = [];
  for (let i = 0; i < entries.length; i += 2) {
    const row = entries.slice(i, i + 2).map((entry) => ({
      text: `${entry.label} (${entry.count})`,
      callback_data: `m:a:cat:${entry.bolim}:0`,
    }));
    keyboard.push(row);
  }
  if (options?.hasKursAccess) {
    keyboard.push([{ text: "⬅️ Kurs testlariga qaytish", callback_data: "m:k:home" }]);
  }

  const expiryText = formatExpiryUz(options?.expiresAt);
  const statusLine = expiryText
    ? `⏳ <i>Shaxsiy ruxsat muddati: ${expiryText} gacha</i>`
    : `♾ <i>Doimiy shaxsiy ruxsat faol</i>`;
  const bodyText =
    `🧪 <b>Ommaviy testlar katalogi (${allQuizzes.length} ta)</b>\n` +
    `${statusLine}\n\n` +
    `Kerakli fan yoki bo‘limni tanlang (istalgan test kodini <code>/quiz_KOD</code> orqali ham ochishingiz mumkin):`;

  return {
    text: options?.greetingPrefix ? `${options.greetingPrefix}\n\n${bodyText}` : bodyText,
    reply_markup: { inline_keyboard: keyboard },
  };
}

export const QUICK_QUIZ_THRESHOLD = 30;
export const QUICK_QUIZ_COUNT = 20;

export function buildAsosiyQuizConfirmPayload(
  quiz: Quiz,
  options?: { hasKursAccess?: boolean; backBolim?: string; backPage?: number }
): MenuMessagePayload {
  const backBolim = options?.backBolim || quiz.bolim || "boshqalar";
  const backPage = Math.max(0, options?.backPage ?? 0);
  const timeSec = quiz.questions[0]?.timeLimitSeconds || 20;
  const keyboard: Array<Array<{ text: string; callback_data: string }>> = [];

  if (quiz.questions.length >= QUICK_QUIZ_THRESHOLD) {
    keyboard.push([
      {
        text: `⚡ Tezkor mashq (${QUICK_QUIZ_COUNT} ta savol)`,
        callback_data: `m:a:go:${quiz.id}:${QUICK_QUIZ_COUNT}`,
      },
    ]);
    keyboard.push([
      {
        text: `📘 To‘liq test (${quiz.questions.length} ta savol)`,
        callback_data: `m:a:go:${quiz.id}:all`,
      },
    ]);
  } else {
    keyboard.push([
      {
        text: `▶️ Boshlash (${quiz.questions.length} ta savol)`,
        callback_data: `m:a:go:${quiz.id}:all`,
      },
    ]);
  }

  keyboard.push([{ text: "⬅️ Orqaga", callback_data: `m:a:cat:${backBolim}:${backPage}` }]);
  if (options?.hasKursAccess) {
    keyboard.push([{ text: "⬅️ Kurs testlariga qaytish", callback_data: "m:k:home" }]);
  }

  const text =
    `🧪 <b>${escapeHtml(quiz.title)}</b>\n\n` +
    `📝 ${escapeHtml(quiz.description)}\n` +
    `❓ Jami savollar: <b>${quiz.questions.length} ta</b> · ⏱ Har biriga: <b>${timeSec} soniya</b>\n\n` +
    `Qaysi rejimda yechmoqchisiz?`;

  return {
    text,
    reply_markup: { inline_keyboard: keyboard },
  };
}

export function buildAsosiyCategoryQuizzesPayload(
  bolim: string,
  page = 0,
  options?: { hasKursAccess?: boolean }
): MenuMessagePayload {
  const matching = allQuizzes.filter((q) => (q.bolim || "boshqalar") === bolim);
  const totalPages = Math.max(1, Math.ceil(matching.length / PAGE_SIZE));
  const safePage = Math.min(Math.max(0, page), totalPages - 1);
  const slice = matching.slice(safePage * PAGE_SIZE, (safePage + 1) * PAGE_SIZE);

  const keyboard: Array<Array<{ text: string; callback_data: string }>> = [];
  for (const quiz of slice) {
    const rawLabel = `${quiz.title} (${quiz.questions.length})`;
    const label = rawLabel.length > 60 ? `${rawLabel.slice(0, 57)}...` : rawLabel;
    const isLarge = quiz.questions.length >= QUICK_QUIZ_THRESHOLD;
    keyboard.push([
      {
        text: label,
        callback_data: isLarge ? `m:a:itm:${quiz.id}:${safePage}` : `m:a:run:${quiz.id}`,
      },
    ]);
  }

  if (totalPages > 1) {
    const navRow: Array<{ text: string; callback_data: string }> = [];
    if (safePage > 0) {
      navRow.push({
        text: "⬅️ Oldingi",
        callback_data: `m:a:cat:${bolim}:${safePage - 1}`,
      });
    }
    if (safePage < totalPages - 1) {
      navRow.push({
        text: "Keyingi ➡️",
        callback_data: `m:a:cat:${bolim}:${safePage + 1}`,
      });
    }
    if (navRow.length > 0) {
      keyboard.push(navRow);
    }
  }

  keyboard.push([{ text: "⬅️ Bo‘limlar", callback_data: "m:a:home" }]);
  if (options?.hasKursAccess) {
    keyboard.push([{ text: "⬅️ Kurs testlariga qaytish", callback_data: "m:k:home" }]);
  }

  const label = getPublicBolimLabel(bolim);
  const bodyText =
    matching.length === 0
      ? `${label}\n\nHozircha bu bo‘limda testlar topilmadi.`
      : `${label} — <b>${matching.length} ta test</b>` +
        (totalPages > 1 ? ` (${safePage + 1}/${totalPages}-sahifa)` : "") +
        `\n\nBoshlash uchun testni tanlang:`;

  return {
    text: bodyText,
    reply_markup: { inline_keyboard: keyboard },
  };
}

async function ensureTrackEnabledOrRedirect(
  ctx: Context,
  shell: Extract<Awaited<ReturnType<typeof resolveTrackShell>>, { shell: "kurs" }>,
  settings: Awaited<ReturnType<typeof getBotSettings>>,
  showStatsButton: boolean,
  hasPublicPrivateAccess = false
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
      buildKursEntryPayload(shell.allowedTracks, "", settings, {
        showStatsButton,
        hasPublicPrivateAccess,
        allowedQuizIdsByTrack: shell.allowedQuizIdsByTrack,
        cohortLabel: shell.cohortLabel,
      })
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

    const hasPublicPrivateAccess =
      ctx.chat?.type === "private" && Boolean(shell.hasPublicPrivateAccess);

    const loadSolvedMapIfPrivate = async () =>
      showStatsButton && ctx.from?.id
        ? await getUserSolvedStatusMap(ctx.from.id)
        : undefined;

    if (data === "m:k:home" || data === "m:k:home:new") {
      const [settings, solvedMap] = await Promise.all([
        getBotSettings(),
        loadSolvedMapIfPrivate(),
      ]);
      const payload = buildKursEntryPayload(shell.allowedTracks, "", settings, {
        showStatsButton,
        hasPublicPrivateAccess,
        allowedQuizIdsByTrack: shell.allowedQuizIdsByTrack,
        cohortLabel: shell.cohortLabel,
        solvedMap,
      });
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
      const [settings, solvedMap] = await Promise.all([
        getBotSettings(),
        loadSolvedMapIfPrivate(),
      ]);
      const preserveMessage = shouldPreservePreviousMessage(ctx, data);
      if (preserveMessage) {
        const payload = buildKursEntryPayload(shell.allowedTracks, "", settings, {
          showStatsButton,
          hasPublicPrivateAccess,
          allowedQuizIdsByTrack: shell.allowedQuizIdsByTrack,
          cohortLabel: shell.cohortLabel,
          solvedMap,
        });
        await ctx.answerCallbackQuery().catch(() => {});
        await ctx.reply(payload.text, {
          parse_mode: "HTML",
          reply_markup: payload.reply_markup,
        });
        return;
      }

      if (!(await ensureTrackEnabledOrRedirect(ctx, shell, settings, showStatsButton, hasPublicPrivateAccess))) {
        return;
      }

      // Menyu ichidagi eski "⬅️ Orqaga" (m:k:list) joriy trackning darslariga qaytadi
      const hasExtraCategories =
        trackExtraTypesCount(shell.trackId, shell.allowedQuizIdsByTrack) > 0;
      const enabledCount = shell.allowedTracks.filter(
        (id) => getTrackEffectiveSettings(settings, id).enabled
      ).length;
      const payload = buildKursMenuPayload(0, "", {
        trackId: shell.trackId,
        tur: "dars",
        hasBackToCategories: hasExtraCategories,
        hasBackToTracks: !hasExtraCategories && enabledCount > 1,
        showStatsButton,
        hasPublicPrivateAccess,
        allowedQuizIdsByTrack: shell.allowedQuizIdsByTrack,
        cohortLabel: shell.cohortLabel,
        solvedMap,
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
      const [settings, solvedMap] = await Promise.all([
        getBotSettings(),
        loadSolvedMapIfPrivate(),
      ]);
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
        trackExtraTypesCount(trackIdRaw, shell.allowedQuizIdsByTrack) > 0
          ? buildKursTrackCategoriesPayload(trackIdRaw, "", hasBackToTracks, {
              showStatsButton,
              hasPublicPrivateAccess,
              allowedQuizIdsByTrack: shell.allowedQuizIdsByTrack,
              cohortLabel: shell.cohortLabel,
            })
          : buildKursMenuPayload(0, "", {
              trackId: trackIdRaw,
              tur: "dars",
              hasBackToTracks,
              showStatsButton,
              hasPublicPrivateAccess,
              allowedQuizIdsByTrack: shell.allowedQuizIdsByTrack,
              cohortLabel: shell.cohortLabel,
              solvedMap,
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
      const [settings, solvedMap] = await Promise.all([
        getBotSettings(),
        loadSolvedMapIfPrivate(),
      ]);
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
      const hasExtraCategories =
        trackExtraTypesCount(trackRaw, shell.allowedQuizIdsByTrack) > 0;
      const payload = buildKursMenuPayload(page, "", {
        trackId: trackRaw,
        tur: turRaw,
        hasBackToCategories: hasExtraCategories,
        hasBackToTracks: !hasExtraCategories && enabledCount > 1,
        showStatsButton,
        hasPublicPrivateAccess,
        allowedQuizIdsByTrack: shell.allowedQuizIdsByTrack,
        cohortLabel: shell.cohortLabel,
        solvedMap,
      });
      await editOrReplyMenu(ctx, payload);
      return;
    }

    if (data.startsWith("m:k:p:")) {
      const page = Number(data.slice("m:k:p:".length)) || 0;
      const [settings, solvedMap] = await Promise.all([
        getBotSettings(),
        loadSolvedMapIfPrivate(),
      ]);
      if (!(await ensureTrackEnabledOrRedirect(ctx, shell, settings, showStatsButton, hasPublicPrivateAccess))) {
        return;
      }
      const hasExtraCategories =
        trackExtraTypesCount(shell.trackId, shell.allowedQuizIdsByTrack) > 0;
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
          hasPublicPrivateAccess,
          allowedQuizIdsByTrack: shell.allowedQuizIdsByTrack,
          cohortLabel: shell.cohortLabel,
          solvedMap,
        })
      );
      return;
    }

    if (data.startsWith("m:k:msh:")) {
      const mshParts = data.slice("m:k:msh:".length).split(":");
      const rawQuizId = mshParts[0];
      const fromPage = Math.max(0, Number(mshParts[1] ?? 0) || 0);
      const mashqPage = Math.max(0, Number(mshParts[2] ?? 0) || 0);
      const parsed = parseKursQuizId(rawQuizId);
      const lesson = parsed ? getKursItemByQuizId(parsed.quizId) : undefined;
      if (!parsed || !lesson || lesson.faol === false) {
        await ctx.answerCallbackQuery({
          text: "⚠️ Ushbu dars mashqlari topilmadi.",
          show_alert: true,
        });
        return;
      }
      if (
        !shell.allowedTracks.includes(parsed.trackId) ||
        !isKursQuizUnlocked(parsed.quizId, shell.allowedQuizIdsByTrack)
      ) {
        await ctx.answerCallbackQuery({
          text: "🔒 Ushbu dars sizning guruhingiz uchun hali ochilmagan.",
          show_alert: true,
        });
        return;
      }
      const settings = await getBotSettings();
      if (!getTrackEffectiveSettings(settings, parsed.trackId).enabled) {
        await ctx.answerCallbackQuery({
          text: `⏸ «${getKursTrackMeta(parsed.trackId).title}» bo‘limi testlari vaqtincha yopiq.`,
          show_alert: true,
        });
        return;
      }
      const payload = buildKursMashqlarPayload(lesson, fromPage, mashqPage);
      if (!payload) {
        await ctx.answerCallbackQuery({
          text: "ℹ️ Ushbu darsda ochiq mashqlar yo‘q.",
          show_alert: true,
        });
        return;
      }
      await editOrReplyMenu(ctx, payload);
      return;
    }

    if (data.startsWith("m:k:itm:")) {
      const itmParts = data.slice("m:k:itm:".length).split(":");
      const rawQuizId = itmParts[0];
      const fromPage = Math.max(0, Number(itmParts[1] ?? 0) || 0);
      const parsed = parseKursQuizId(rawQuizId);
      const lesson = parsed ? getKursItemByQuizId(parsed.quizId) : undefined;
      if (!parsed || !lesson || lesson.faol === false) {
        await ctx.answerCallbackQuery({
          text: "⚠️ Ushbu test topilmadi yoki vaqtincha yopiq.",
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
      if (!isKursQuizUnlocked(parsed.quizId, shell.allowedQuizIdsByTrack)) {
        await ctx.answerCallbackQuery({
          text: "🔒 Ushbu test sizning guruhingiz uchun hali ochilmagan.",
          show_alert: true,
        });
        return;
      }
      const [settings, solvedMap] = await Promise.all([
        getBotSettings(),
        loadSolvedMapIfPrivate(),
      ]);
      const trackCfg = getTrackEffectiveSettings(settings, parsed.trackId);
      if (!trackCfg.enabled) {
        await ctx.answerCallbackQuery({
          text: `⏸ «${getKursTrackMeta(parsed.trackId).title}» bo‘limi testlari vaqtincha yopiq.`,
          show_alert: true,
        });
        return;
      }
      const backCb = `m:k:lst:${parsed.trackId}:${parsed.tur}:${fromPage}`;
      const payload = buildKursItemConfirmPayload(lesson, trackCfg.questionTimeSeconds, backCb, {
        solvedBadge: solvedMap?.get(lesson.quizId),
        fromPage,
      });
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
      const [settings, solvedMap] = await Promise.all([
        getBotSettings(),
        loadSolvedMapIfPrivate(),
      ]);
      const trackCfg = getTrackEffectiveSettings(settings, shell.trackId);
      if (!(await ensureTrackEnabledOrRedirect(ctx, shell, settings, showStatsButton))) {
        return;
      }
      const targetQuizId = formatKursQuizId(darsNum, shell.trackId, "dars");
      if (!isKursQuizUnlocked(targetQuizId, shell.allowedQuizIdsByTrack)) {
        await ctx.answerCallbackQuery({
          text: "🔒 Ushbu dars testi sizning guruhingiz uchun hali ochilmagan.",
          show_alert: true,
        });
        return;
      }
      const unlockedDarsList = getUnlockedActiveKursLessons(
        { trackId: shell.trackId, tur: "dars" },
        shell.allowedQuizIdsByTrack
      );
      const idxInUnlocked = unlockedDarsList.findIndex((item) => item.dars === darsNum);
      const resolvedFromPage = idxInUnlocked >= 0 ? Math.floor(idxInUnlocked / PAGE_SIZE) : 0;
      const l = getKursLessonByNumber(darsNum, shell.trackId, "dars");
      const payload = l
        ? buildKursItemConfirmPayload(
            l,
            trackCfg.questionTimeSeconds,
            shell.trackId === "k0_ch1" ? undefined : `m:k:lst:${shell.trackId}:dars:0`,
            {
              solvedBadge: solvedMap?.get(l.quizId),
              fromPage: resolvedFromPage,
            }
          )
        : null;
      if (!payload) {
        await ctx.answerCallbackQuery({
          text: "⚠️ Ushbu dars testi topilmadi yoki vaqtincha yopiq.",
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

  // Avval yuborilgan asosiy menyu va admin e'lon tugmalari
  const isPrivatePublicVip = ctx.chat?.type === "private" && Boolean(shell.hasPublicPrivateAccess);

  if (data.startsWith("m:a:itm:")) {
    if (!isPrivatePublicVip && shell.shell !== "asosiy") {
      await ctx.answerCallbackQuery({
        text: "⚠️ Bu test faqat ommaviy (asosiy) guruhlar uchun.",
        show_alert: true,
      });
      return;
    }
    if (ctx.chat?.type === "private" && !isPrivatePublicVip) {
      await replyPrivateNotParticipant(ctx, "not_participant");
      return;
    }
    const parts = data.slice("m:a:itm:".length).split(":");
    const quizId = parts[0] || "";
    const backPage = Math.max(0, Number(parts[1] ?? 0) || 0);
    const quiz = getQuizById(quizId);
    if (!quiz) {
      await ctx.answerCallbackQuery({
        text: "❌ Bunday test topilmadi.",
        show_alert: true,
      });
      return;
    }
    await editOrReplyMenu(
      ctx,
      buildAsosiyQuizConfirmPayload(quiz, {
        hasKursAccess: shell.shell === "kurs",
        backBolim: quiz.bolim || "boshqalar",
        backPage,
      })
    );
    return;
  }

  if (data.startsWith("m:a:go:")) {
    if (shell.shell === "asosiy" || isPrivatePublicVip) {
      const parts = data.slice("m:a:go:".length).split(":");
      const quizId = parts[0] || "";
      const modeRaw = parts[1] || "all";
      const parsedLimit = modeRaw === "all" ? undefined : parseInt(modeRaw, 10);
      const questionLimit =
        parsedLimit !== undefined && Number.isInteger(parsedLimit) && parsedLimit >= 5
          ? parsedLimit
          : undefined;
      await startQuizById(ctx, quizId, { fromCallback: true, questionLimit });
    } else {
      await ctx.answerCallbackQuery({
        text: "⚠️ Bu test faqat ommaviy (asosiy) guruhlar uchun.",
        show_alert: true,
      });
    }
    return;
  }

  if (data.startsWith("m:a:run:")) {
    if (shell.shell === "asosiy" || isPrivatePublicVip) {
      const quizId = data.slice("m:a:run:".length);
      await startQuizById(ctx, quizId, { fromCallback: true });
    } else {
      await ctx.answerCallbackQuery({
        text: "⚠️ Bu test faqat ommaviy (asosiy) guruhlar uchun.",
        show_alert: true,
      });
    }
    return;
  }

  if (data.startsWith("m:a:cat:")) {
    if (!isPrivatePublicVip && shell.shell !== "asosiy") {
      await ctx.answerCallbackQuery({
        text: "Kurs testlarini darslar ro‘yxatidan tanlang.",
      });
      return;
    }
    if (ctx.chat?.type === "private" && !isPrivatePublicVip) {
      await replyPrivateNotParticipant(ctx, "not_participant");
      return;
    }
    const rest = data.slice("m:a:cat:".length);
    const lastColon = rest.lastIndexOf(":");
    const bolim = lastColon >= 0 ? rest.slice(0, lastColon) : rest;
    const page = lastColon >= 0 ? Math.max(0, Number(rest.slice(lastColon + 1)) || 0) : 0;
    await editOrReplyMenu(
      ctx,
      buildAsosiyCategoryQuizzesPayload(bolim, page, {
        hasKursAccess: shell.shell === "kurs",
      })
    );
    return;
  }

  if (data.startsWith("m:a:")) {
    if (isPrivatePublicVip) {
      const payload = buildAsosiyMenuPayload({
        hasKursAccess: shell.shell === "kurs",
        expiresAt: shell.publicPrivateExpiresAt,
      });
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
    if (shell.shell === "asosiy") {
      await editOrReplyMenu(ctx, buildQuizCodesPayload());
    } else {
      await ctx.answerCallbackQuery({ text: "Kurs testlarini darslar ro‘yxatidan tanlang." });
    }
  }
}
