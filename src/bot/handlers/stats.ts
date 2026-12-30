import { Context } from "grammy";
import { escapeHtml } from "../../quiz/quizManager.js";
import {
  getAllKursTracksMeta,
  getKursTrackMeta,
  isValidKursTrackId,
  KursContentType,
  KursTrackId,
} from "../../kurs/kursCatalog.js";
import {
  getGroupAggregateLeaderboard,
  getStudentProgressReport,
  isValidActivityTimestamp,
  ResultScope,
  StudentAttemptItem,
  StudentModuleMatrixRow,
  StudentProgressReport,
} from "../../kurs/progressService.js";
import { getBotSettings, getTrackEffectiveSettings } from "../../settings/botSettings.js";
import {
  isKursQuizUnlocked,
  replyGroupDisabledOnce,
  replyPrivateNotParticipant,
  resolveTrackShell,
  TrackAccessRestrictions,
} from "../../shell/shell.js";
import {
  editOrReplyMenu,
  MenuMessagePayload,
  shouldPreservePreviousMessage,
} from "./menuUtils.js";

const MODULES_PAGE_SIZE = 6;
const HISTORY_PAGE_SIZE = 7;

const TRACK_ICON: Record<KursTrackId, string> = {
  k0_ch1: "📘",
  k0_ch2: "📗",
  org_0: "🧪",
};

const SCOPE_LABELS: Record<ResultScope | "all", string> = {
  all: "Barchasi",
  private: "Shaxsiy chat",
  group: "Guruhlar",
};

const TUR_SHORT_LABELS: Record<KursContentType, string> = {
  dars: "Dars",
  masala: "Masala",
  nazorat: "Nazorat",
};

function buildProgressBar(percent: number, width = 10): string {
  const clamped = Math.max(0, Math.min(100, Math.round(percent)));
  const filled = Math.round((clamped / 100) * width);
  return `${"█".repeat(filled)}${"░".repeat(Math.max(0, width - filled))}`;
}

function formatTashkentDateTime(iso: string | null | undefined): string {
  if (!isValidActivityTimestamp(iso)) return "";
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return "";
  // UTC+5 (Toshkent vaqti) barqaror formatlash
  const d = new Date(ts + 5 * 3_600_000);
  const dd = String(d.getUTCDate()).padStart(2, "0");
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const min = String(d.getUTCMinutes()).padStart(2, "0");
  return `${dd}.${mm} ${hh}:${min}`;
}

function trimLabel(text: string, maxLen = 36): string {
  const clean = text.trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 3)}...`;
}

function getModuleBestPercent(
  row: StudentModuleMatrixRow,
  scope: ResultScope | "all"
): { attempted: boolean; bestPercent: number; passed: boolean; attempts: number } {
  if (scope === "private") {
    return row.private
      ? {
          attempted: true,
          bestPercent: row.private.bestPercentage,
          passed: row.private.passed,
          attempts: row.private.attempts,
        }
      : { attempted: false, bestPercent: 0, passed: false, attempts: 0 };
  }
  if (scope === "group") {
    return row.group
      ? {
          attempted: true,
          bestPercent: row.group.bestPercentage,
          passed: row.group.passed,
          attempts: row.group.attempts,
        }
      : { attempted: false, bestPercent: 0, passed: false, attempts: 0 };
  }
  const hasAny = Boolean(row.private || row.group);
  if (!hasAny) {
    return { attempted: false, bestPercent: 0, passed: false, attempts: 0 };
  }
  const bestPercent = Math.max(row.private?.bestPercentage ?? 0, row.group?.bestPercentage ?? 0);
  const passed = Boolean(row.private?.passed || row.group?.passed);
  const attempts = (row.private?.attempts ?? 0) + (row.group?.attempts ?? 0);
  return { attempted: true, bestPercent, passed, attempts };
}

function filterAllowedMatrix(
  report: StudentProgressReport,
  allowedTracks: KursTrackId[],
  trackId?: KursTrackId
): StudentModuleMatrixRow[] {
  const allowedSet = new Set(allowedTracks);
  return report.moduleMatrix.filter((row) => {
    if (!allowedSet.has(row.trackId)) return false;
    if (trackId && row.trackId !== trackId) return false;
    return true;
  });
}

function summarizeModuleRowText(row: StudentModuleMatrixRow, scope: ResultScope | "all"): string {
  const stats = getModuleBestPercent(row, scope);
  const prefix =
    row.tur === "dars"
      ? `${row.darsNumber}-dars`
      : `${row.darsNumber}-${TUR_SHORT_LABELS[row.tur].toLowerCase()}`;
  const title = escapeHtml(trimLabel(row.mavzu, 28));
  const icon = !stats.attempted ? "⬜" : stats.passed ? "✅" : "🟡";

  if (!stats.attempted) {
    return `${icon} <b>${prefix}:</b> ${title} — yechilmagan`;
  }

  if (scope === "all") {
    const parts: string[] = [];
    if (row.private) parts.push(`👤 ${row.private.bestPercentage}%`);
    if (row.group) parts.push(`👥 ${row.group.bestPercentage}%`);
    return `${icon} <b>${prefix}:</b> ${title} (${parts.join(" | ")})`;
  }

  return `${icon} <b>${prefix}:</b> ${title} — <b>${stats.bestPercent}%</b> (${stats.attempts} marta)`;
}

function chunkButtons(
  items: Array<{ text: string; callback_data: string }>,
  perRow = 2
): Array<Array<{ text: string; callback_data: string }>> {
  const rows: Array<Array<{ text: string; callback_data: string }>> = [];
  for (let i = 0; i < items.length; i += perRow) {
    rows.push(items.slice(i, i + perRow));
  }
  return rows;
}

export function buildStatsHomePayload(
  report: StudentProgressReport,
  allowedTracks: KursTrackId[],
  settings?: Awaited<ReturnType<typeof getBotSettings>>
): MenuMessagePayload {
  const enabledTracks = settings
    ? allowedTracks.filter((id) => getTrackEffectiveSettings(settings, id).enabled)
    : allowedTracks;
  const displayTracks = enabledTracks.length > 0 ? enabledTracks : allowedTracks;

  const displayName = escapeHtml(report.user.ism || report.user.firstName || "O‘quvchi");
  const { overall, private: priv, group: grp } = report.summary;

  const lines: string[] = [];
  lines.push(`📊 <b>Mening natijalarim — ${displayName}</b>`);
  lines.push("");

  if (overall.attempts === 0) {
    lines.push("Hozircha yechilgan testlar tarixi yo‘q.");
    lines.push("Birinchi testni yechganingizdan so‘ng shaxsiy va guruh natijalaringiz shu yerda ko‘rinadi.");
  } else {
    lines.push(
      `🏆 <b>Umumiy:</b> ${overall.attempts} ta urinish · o‘rtacha <b>${overall.avgPercentage}%</b> · eng yaxshi <b>${overall.bestPercentage}%</b>`
    );
    lines.push(
      `👤 <b>Shaxsiy chat:</b> ${priv.attempts} ta urinish · o‘rtacha <b>${priv.avgPercentage}%</b> · eng yaxshi <b>${priv.bestPercentage}%</b>`
    );
    lines.push(
      `👥 <b>Guruhlar:</b> ${grp.attempts} ta urinish · o‘rtacha <b>${grp.avgPercentage}%</b> · eng yaxshi <b>${grp.bestPercentage}%</b>`
    );
  }

  const trackSummaries = report.trackSummaries.filter((t) => displayTracks.includes(t.trackId));
  if (trackSummaries.length > 0) {
    lines.push("");
    lines.push("📚 <b>Kurslar bo‘yicha o‘zlashtirish:</b>");
    for (const t of trackSummaries) {
      const icon = TRACK_ICON[t.trackId] || "📘";
      const bar = buildProgressBar(t.completionPercent, 8);
      const privStr = t.solvedPrivateCount > 0 ? `👤 ${t.avgPrivatePercentage}%` : "👤 —";
      const grpStr = t.solvedGroupCount > 0 ? `👥 ${t.avgGroupPercentage}%` : "👥 —";
      lines.push(
        `${icon} <b>${escapeHtml(t.shortTitle)}:</b> [${bar}] <b>${t.completionPercent}%</b> (${t.solvedAnyCount}/${t.totalActiveModules} · ✅ ${t.passedCount})\n   ${privStr} | ${grpStr}`
      );
    }
  }

  const allowedMatrix = filterAllowedMatrix(report, displayTracks);
  const weakUnpassed = allowedMatrix.filter((m) => {
    const st = getModuleBestPercent(m, "all");
    return st.attempted && !st.passed;
  });
  const nextUnsolved = allowedMatrix.find((m) => !getModuleBestPercent(m, "all").attempted);

  lines.push("");
  if (weakUnpassed.length > 0) {
    const topWeak = [...weakUnpassed].sort(
      (a, b) => getModuleBestPercent(a, "all").bestPercent - getModuleBestPercent(b, "all").bestPercent
    )[0];
    lines.push(
      `💡 <b>Tavsiya:</b> ${weakUnpassed.length} ta mavzudan o‘tish chegarasidan past natija qolgan (masalan, «${escapeHtml(
        trimLabel(topWeak.mavzu, 30)
      )}»). «⚠️ Sust mavzular» bo‘limidan qayta ishlab chiqing.`
    );
  } else if (nextUnsolved) {
    lines.push(
      `💡 <b>Keyingi qadam:</b> «${escapeHtml(trimLabel(nextUnsolved.mavzu, 32))}» mavzusini yechishga tayyorsiz!`
    );
  } else if (allowedMatrix.length > 0) {
    lines.push("🎉 <b>Ajoyib!</b> Barcha ochiq mavzularni muvaffaqiyatli o‘zlashtirgansiz.");
  }

  const keyboard: Array<Array<{ text: string; callback_data: string }>> = [
    [
      { text: "👤 Shaxsiy", callback_data: "m:s:scp:private:all" },
      { text: "👥 Guruh", callback_data: "m:s:scp:group:all" },
      { text: "📊 Hammasi", callback_data: "m:s:scp:all:all" },
    ],
  ];

  if (displayTracks.length > 0) {
    const trackButtons = displayTracks.map((tId) => {
      const meta = getKursTrackMeta(tId);
      const icon = TRACK_ICON[tId] || "📘";
      return {
        text: `${icon} ${trimLabel(meta.shortTitle, 18)}`,
        callback_data: `m:s:trk:${tId}:all:0`,
      };
    });
    keyboard.push(...chunkButtons(trackButtons, 2));
  }

  keyboard.push([
    { text: `⚠️ Sust mavzular${weakUnpassed.length > 0 ? ` (${weakUnpassed.length})` : ""}`, callback_data: "m:s:weak:all" },
    { text: "🕒 Oxirgi urinishlar", callback_data: "m:s:hist:all:0" },
  ]);

  keyboard.push([
    { text: "📚 Testlar menyusi", callback_data: "m:k:home" },
    { text: "🔄 Yangilash", callback_data: "m:s:home" },
  ]);

  return {
    text: lines.join("\n"),
    reply_markup: { inline_keyboard: keyboard },
  };
}

export function buildStatsScopePayload(
  report: StudentProgressReport,
  allowedTracks: KursTrackId[],
  scope: ResultScope | "all",
  trackFilter: KursTrackId | "all"
): MenuMessagePayload {
  const effectiveTrack =
    trackFilter !== "all" && allowedTracks.includes(trackFilter) ? trackFilter : "all";
  const trackSet = new Set<KursTrackId>(allowedTracks);
  const attempts = report.recentAttempts.filter((a) => {
    if (scope !== "all" && a.scope !== scope) return false;
    if (effectiveTrack !== "all") return a.trackId === effectiveTrack;
    return a.trackId === "asosiy" || trackSet.has(a.trackId);
  });

  const statsSummary =
    effectiveTrack === "all"
      ? scope === "private"
        ? report.summary.private
        : scope === "group"
        ? report.summary.group
        : report.summary.overall
      : (() => {
          if (attempts.length === 0) {
            return {
              attempts: 0,
              uniqueQuizzes: 0,
              avgPercentage: 0,
              bestPercentage: 0,
              passedCount: 0,
              passRate: 0,
            };
          }
          const uniq = new Set(attempts.map((a) => a.quizId));
          const sum = attempts.reduce((acc, a) => acc + a.percentage, 0);
          const best = Math.max(...attempts.map((a) => a.percentage));
          const passed = attempts.filter((a) => a.passed).length;
          return {
            attempts: attempts.length,
            uniqueQuizzes: uniq.size,
            avgPercentage: Math.round(sum / attempts.length),
            bestPercentage: best,
            passedCount: passed,
            passRate: Math.round((passed / attempts.length) * 100),
          };
        })();

  const scopeIcon = scope === "private" ? "👤" : scope === "group" ? "👥" : "📊";
  const trackLabel =
    effectiveTrack === "all"
      ? "Barcha bo‘limlar"
      : getKursTrackMeta(effectiveTrack).shortTitle;

  const lines: string[] = [
    `${scopeIcon} <b>${SCOPE_LABELS[scope]} statistikasi</b> · <i>${escapeHtml(trackLabel)}</i>`,
    "",
    `📝 Urinishlar soni: <b>${statsSummary.attempts} ta</b>`,
    `🧩 Yechilgan noyob testlar: <b>${statsSummary.uniqueQuizzes} ta</b>`,
    `📈 O‘rtacha natija: <b>${statsSummary.avgPercentage}%</b>`,
    `🏆 Eng yuqori natija: <b>${statsSummary.bestPercentage}%</b>`,
    `✅ Muvaffaqiyatli o‘tilgan urinishlar: <b>${statsSummary.passRate}%</b>`,
  ];

  const lastAt =
    scope === "private"
      ? report.user.lastPrivateAt
      : scope === "group"
      ? report.user.lastGroupAt
      : report.user.lastActivityAt;
  const formattedLast = formatTashkentDateTime(lastAt);
  if (formattedLast) {
    lines.push(`🕒 Oxirgi faollik: <b>${formattedLast}</b>`);
  }

  const scopedMatrix = filterAllowedMatrix(
    report,
    allowedTracks,
    effectiveTrack === "all" ? undefined : effectiveTrack
  );
  if (scopedMatrix.length > 0) {
    let solved = 0;
    let passed = 0;
    for (const m of scopedMatrix) {
      const st = getModuleBestPercent(m, scope);
      if (st.attempted) solved++;
      if (st.passed) passed++;
    }
    const pct = Math.round((solved / scopedMatrix.length) * 100);
    lines.push("");
    lines.push(
      `📚 Modullar: [${buildProgressBar(pct, 8)}] <b>${solved}/${scopedMatrix.length}</b> yechilgan (✅ ${passed} o‘tilgan)`
    );
  }

  const firstTrack = effectiveTrack === "all" ? allowedTracks[0] || "k0_ch1" : effectiveTrack;
  const keyboard: Array<Array<{ text: string; callback_data: string }>> = [
    [
      {
        text: scope === "private" ? "✅ 👤 Shaxsiy" : "👤 Shaxsiy",
        callback_data: `m:s:scp:private:${effectiveTrack}`,
      },
      {
        text: scope === "group" ? "✅ 👥 Guruh" : "👥 Guruh",
        callback_data: `m:s:scp:group:${effectiveTrack}`,
      },
      {
        text: scope === "all" ? "✅ 📊 Hammasi" : "📊 Hammasi",
        callback_data: `m:s:scp:all:${effectiveTrack}`,
      },
    ],
  ];

  if (allowedTracks.length > 1) {
    const trackTabs = [
      {
        text: effectiveTrack === "all" ? "✅ Hammasi" : "Hammasi",
        callback_data: `m:s:scp:${scope}:all`,
      },
      ...allowedTracks.map((tId) => ({
        text:
          effectiveTrack === tId
            ? `✅ ${trimLabel(getKursTrackMeta(tId).shortTitle, 14)}`
            : trimLabel(getKursTrackMeta(tId).shortTitle, 16),
        callback_data: `m:s:scp:${scope}:${tId}`,
      })),
    ];
    keyboard.push(...chunkButtons(trackTabs, 2));
  }

  keyboard.push([
    { text: "📚 Modullar holati", callback_data: `m:s:trk:${firstTrack}:${scope}:0` },
    { text: "🕒 Urinishlar", callback_data: `m:s:hist:${scope}:0` },
  ]);
  keyboard.push([{ text: "⬅️ Natijalar bosh sahifasi", callback_data: "m:s:home" }]);

  return {
    text: lines.join("\n"),
    reply_markup: { inline_keyboard: keyboard },
  };
}

export function buildStatsTrackModulesPayload(
  report: StudentProgressReport,
  allowedTracks: KursTrackId[],
  trackId: KursTrackId,
  scope: ResultScope | "all",
  page = 0
): MenuMessagePayload {
  const safeTrack = allowedTracks.includes(trackId) ? trackId : allowedTracks[0] || "k0_ch1";
  const modules = filterAllowedMatrix(report, allowedTracks, safeTrack);
  const totalPages = Math.max(1, Math.ceil(modules.length / MODULES_PAGE_SIZE));
  const safePage = Math.min(Math.max(0, page), totalPages - 1);
  const slice = modules.slice(safePage * MODULES_PAGE_SIZE, (safePage + 1) * MODULES_PAGE_SIZE);

  const meta = getKursTrackMeta(safeTrack);
  const icon = TRACK_ICON[safeTrack] || "📘";

  let solvedCount = 0;
  let passedCount = 0;
  for (const m of modules) {
    const st = getModuleBestPercent(m, scope);
    if (st.attempted) solvedCount++;
    if (st.passed) passedCount++;
  }
  const completionPct = modules.length > 0 ? Math.round((solvedCount / modules.length) * 100) : 0;

  const lines: string[] = [
    `${icon} <b>${escapeHtml(meta.title)}</b> · <i>${SCOPE_LABELS[scope]}</i>`,
    `[${buildProgressBar(completionPct, 10)}] <b>${solvedCount}/${modules.length}</b> yechilgan · ✅ <b>${passedCount}</b> o‘tilgan`,
    "",
  ];

  if (slice.length === 0) {
    lines.push("Bu kurs bo‘limida hozircha faol test modullari mavjud emas.");
  } else {
    for (const row of slice) {
      lines.push(summarizeModuleRowText(row, scope));
    }
    if (totalPages > 1) {
      lines.push("");
      lines.push(`<i>Sahifa ${safePage + 1}/${totalPages} · Testni boshlash uchun tugmani bosing:</i>`);
    } else {
      lines.push("");
      lines.push("<i>Kerakli testni qayta yechish yoki boshlash uchun pastdan tanlang:</i>");
    }
  }

  const keyboard: Array<Array<{ text: string; callback_data: string }>> = [];

  if (slice.length > 0) {
    const launchBtns = slice.map((m) => {
      const st = getModuleBestPercent(m, scope);
      const actIcon = st.attempted ? "🔄" : "▶️";
      const prefix = m.tur === "dars" ? `${m.darsNumber}-dars` : `${m.darsNumber}-${TUR_SHORT_LABELS[m.tur]}`;
      return {
        text: `${actIcon} ${prefix}: ${trimLabel(m.mavzu, 14)}`,
        callback_data: `m:k:itm:${m.quizId}:0`,
      };
    });
    keyboard.push(...chunkButtons(launchBtns, 2));
  }

  if (totalPages > 1) {
    const navRow: Array<{ text: string; callback_data: string }> = [];
    if (safePage > 0) {
      navRow.push({
        text: "⬅️ Oldingi",
        callback_data: `m:s:trk:${safeTrack}:${scope}:${safePage - 1}`,
      });
    }
    if (safePage < totalPages - 1) {
      navRow.push({
        text: "Keyingi ➡️",
        callback_data: `m:s:trk:${safeTrack}:${scope}:${safePage + 1}`,
      });
    }
    if (navRow.length > 0) keyboard.push(navRow);
  }

  keyboard.push([
    {
      text: scope === "private" ? "✅ 👤 Shaxsiy" : "👤 Shaxsiy",
      callback_data: `m:s:trk:${safeTrack}:private:0`,
    },
    {
      text: scope === "group" ? "✅ 👥 Guruh" : "👥 Guruh",
      callback_data: `m:s:trk:${safeTrack}:group:0`,
    },
    {
      text: scope === "all" ? "✅ 📊 Ikkalasi" : "📊 Ikkalasi",
      callback_data: `m:s:trk:${safeTrack}:all:0`,
    },
  ]);

  keyboard.push([
    { text: "⚠️ Sust mavzular", callback_data: `m:s:weak:${safeTrack}` },
    { text: "⬅️ Natijalar", callback_data: "m:s:home" },
  ]);

  return {
    text: lines.join("\n"),
    reply_markup: { inline_keyboard: keyboard },
  };
}

export function buildStatsWeakPayload(
  report: StudentProgressReport,
  allowedTracks: KursTrackId[],
  trackFilter: KursTrackId | "all"
): MenuMessagePayload {
  const effectiveTrack =
    trackFilter !== "all" && allowedTracks.includes(trackFilter) ? trackFilter : "all";
  const modules = filterAllowedMatrix(
    report,
    allowedTracks,
    effectiveTrack === "all" ? undefined : effectiveTrack
  );

  const attempted = modules
    .map((m) => ({ row: m, st: getModuleBestPercent(m, "all") }))
    .filter((item) => item.st.attempted);

  const unpassed = attempted
    .filter((item) => !item.st.passed)
    .sort((a, b) => a.st.bestPercent - b.st.bestPercent);

  const improvable = attempted
    .filter((item) => item.st.passed && item.st.bestPercent < 90)
    .sort((a, b) => a.st.bestPercent - b.st.bestPercent);

  const targetList = (unpassed.length > 0 ? unpassed : improvable).slice(0, 8);
  const trackLabel =
    effectiveTrack === "all" ? "Barcha kurslar" : getKursTrackMeta(effectiveTrack).shortTitle;

  const lines: string[] = [
    `⚠️ <b>Sust mavzular va qayta ishlash</b> · <i>${escapeHtml(trackLabel)}</i>`,
    "",
  ];

  if (attempted.length === 0) {
    lines.push("Hozircha yechilgan kurs modullari yo‘q.");
    lines.push("Test yechishni boshlang — natijasi past mavzular avtomatik shu ro‘yxatga tushadi.");
  } else if (unpassed.length > 0) {
    lines.push(`O‘tish chegarasidan past qolgan mavzular (${unpassed.length} ta):`);
    lines.push("");
    for (const item of targetList) {
      const m = item.row;
      const meta = getKursTrackMeta(m.trackId);
      const prefix = m.tur === "dars" ? `${m.darsNumber}-dars` : `${m.darsNumber}-${TUR_SHORT_LABELS[m.tur].toLowerCase()}`;
      lines.push(
        `🔴 <b>${prefix}. ${escapeHtml(trimLabel(m.mavzu, 28))}</b> (${escapeHtml(meta.shortTitle)}) — eng yaxshi <b>${item.st.bestPercent}%</b>`
      );
    }
    lines.push("");
    lines.push("<i>Qayta yechib ballingizni oshirish uchun mavzuni tanlang:</i>");
  } else if (improvable.length > 0) {
    lines.push("✅ Barcha yechilgan mavzulardan o‘tish chegarasidan yuqori natija olgansiz!");
    lines.push(`90% dan past natijalarni yanada mustahkamlash mumkin (${improvable.length} ta):`);
    lines.push("");
    for (const item of targetList) {
      const m = item.row;
      const prefix = m.tur === "dars" ? `${m.darsNumber}-dars` : `${m.darsNumber}-${TUR_SHORT_LABELS[m.tur].toLowerCase()}`;
      lines.push(`🟡 <b>${prefix}. ${escapeHtml(trimLabel(m.mavzu, 30))}</b> — <b>${item.st.bestPercent}%</b>`);
    }
  } else {
    lines.push("🏆 <b>Barakalla!</b> Barcha yechgan testlaringizdan 90%+ yuqori natija ko‘rsatgansiz.");
  }

  const keyboard: Array<Array<{ text: string; callback_data: string }>> = [];
  if (targetList.length > 0) {
    const retakeBtns = targetList.map((item) => {
      const m = item.row;
      const prefix = m.tur === "dars" ? `${m.darsNumber}-dars` : `${m.darsNumber}-${TUR_SHORT_LABELS[m.tur]}`;
      return {
        text: `🔄 ${prefix} (${item.st.bestPercent}%)`,
        callback_data: `m:k:itm:${m.quizId}:0`,
      };
    });
    keyboard.push(...chunkButtons(retakeBtns, 2));
  }

  if (allowedTracks.length > 1) {
    const trackFilterBtns = [
      {
        text: effectiveTrack === "all" ? "✅ Barchasi" : "Barchasi",
        callback_data: "m:s:weak:all",
      },
      ...allowedTracks.map((tId) => ({
        text:
          effectiveTrack === tId
            ? `✅ ${trimLabel(getKursTrackMeta(tId).shortTitle, 14)}`
            : trimLabel(getKursTrackMeta(tId).shortTitle, 16),
        callback_data: `m:s:weak:${tId}`,
      })),
    ];
    keyboard.push(...chunkButtons(trackFilterBtns, 2));
  }

  keyboard.push([
    { text: "📚 Testlar menyusi", callback_data: "m:k:home" },
    { text: "⬅️ Natijalar", callback_data: "m:s:home" },
  ]);

  return {
    text: lines.join("\n"),
    reply_markup: { inline_keyboard: keyboard },
  };
}

function formatAttemptLine(att: StudentAttemptItem, num: number): string {
  const scopeIcon = att.scope === "private" ? "👤" : "👥";
  const statusIcon = att.passed ? "✅" : "🟡";
  const dt = formatTashkentDateTime(att.createdAt);
  const dtSuffix = dt ? ` · ${dt}` : "";
  return (
    `${num}. ${scopeIcon} <b>${escapeHtml(trimLabel(att.quizTitle, 32))}</b>\n` +
    `   ${statusIcon} <b>${att.score}/${att.totalQuestions} (${att.percentage}%)</b> · ⏱ ${att.totalTimeSeconds}s${dtSuffix}`
  );
}

export function buildStatsHistoryPayload(
  report: StudentProgressReport,
  allowedTracks: KursTrackId[],
  scope: ResultScope | "all",
  page = 0
): MenuMessagePayload {
  const allowedSet = new Set<KursTrackId>(allowedTracks);
  const attempts = report.recentAttempts.filter((a) => {
    if (scope !== "all" && a.scope !== scope) return false;
    return a.trackId === "asosiy" || allowedSet.has(a.trackId);
  });

  const totalPages = Math.max(1, Math.ceil(attempts.length / HISTORY_PAGE_SIZE));
  const safePage = Math.min(Math.max(0, page), totalPages - 1);
  const slice = attempts.slice(safePage * HISTORY_PAGE_SIZE, (safePage + 1) * HISTORY_PAGE_SIZE);

  const lines: string[] = [
    `🕒 <b>Oxirgi urinishlar tarixi</b> · <i>${SCOPE_LABELS[scope]}</i> (${attempts.length} ta)`,
    "",
  ];

  if (slice.length === 0) {
    lines.push("Tanlangan muhit bo‘yicha hali yechilgan testlar yo‘q.");
  } else {
    slice.forEach((att, idx) => {
      lines.push(formatAttemptLine(att, safePage * HISTORY_PAGE_SIZE + idx + 1));
    });
    if (totalPages > 1) {
      lines.push("");
      lines.push(`<i>Sahifa ${safePage + 1}/${totalPages}</i>`);
    }
  }

  const keyboard: Array<Array<{ text: string; callback_data: string }>> = [
    [
      {
        text: scope === "private" ? "✅ 👤 Shaxsiy" : "👤 Shaxsiy",
        callback_data: "m:s:hist:private:0",
      },
      {
        text: scope === "group" ? "✅ 👥 Guruh" : "👥 Guruh",
        callback_data: "m:s:hist:group:0",
      },
      {
        text: scope === "all" ? "✅ 📊 Hammasi" : "📊 Hammasi",
        callback_data: "m:s:hist:all:0",
      },
    ],
  ];

  if (totalPages > 1) {
    const navRow: Array<{ text: string; callback_data: string }> = [];
    if (safePage > 0) {
      navRow.push({ text: "⬅️ Oldingi", callback_data: `m:s:hist:${scope}:${safePage - 1}` });
    }
    if (safePage < totalPages - 1) {
      navRow.push({ text: "Keyingi ➡️", callback_data: `m:s:hist:${scope}:${safePage + 1}` });
    }
    if (navRow.length > 0) keyboard.push(navRow);
  }

  keyboard.push([
    { text: "⚠️ Sust mavzular", callback_data: "m:s:weak:all" },
    { text: "⬅️ Natijalar", callback_data: "m:s:home" },
  ]);

  return {
    text: lines.join("\n"),
    reply_markup: { inline_keyboard: keyboard },
  };
}

function resolveDisplayTracks(
  allowedTracks: KursTrackId[],
  settings: Awaited<ReturnType<typeof getBotSettings>>
): KursTrackId[] {
  const enabled = allowedTracks.filter((id) => getTrackEffectiveSettings(settings, id).enabled);
  return enabled.length > 0 ? enabled : allowedTracks;
}

export function applyRestrictionsToStudentReport(
  report: StudentProgressReport,
  allowedQuizIdsByTrack?: TrackAccessRestrictions
): StudentProgressReport {
  if (!allowedQuizIdsByTrack) return report;

  const filteredMatrix = report.moduleMatrix.filter((row) => {
    if (row.private || row.group) return true;
    return isKursQuizUnlocked(row.quizId, allowedQuizIdsByTrack);
  });

  const trackSummaries = report.trackSummaries.map((ts) => {
    const rows = filteredMatrix.filter((r) => r.trackId === ts.trackId);
    const totalActiveModules = rows.length;
    const solvedPrivateCount = rows.filter((r) => Boolean(r.private)).length;
    const solvedGroupCount = rows.filter((r) => Boolean(r.group)).length;
    const solvedAnyCount = rows.filter((r) => Boolean(r.private || r.group)).length;
    const passedCount = rows.filter((r) => Boolean(r.private?.passed || r.group?.passed)).length;
    const completionPercent =
      totalActiveModules > 0 ? Math.round((solvedAnyCount / totalActiveModules) * 100) : 0;
    return {
      ...ts,
      totalActiveModules,
      solvedPrivateCount,
      solvedGroupCount,
      solvedAnyCount,
      passedCount,
      completionPercent,
    };
  });

  return {
    ...report,
    trackSummaries,
    moduleMatrix: filteredMatrix,
  };
}

/**
 * Telegramda /natijalar yoki /stat buyrug'ini qayta ishlash
 */
export async function handleMyStatsCommand(
  ctx: Context,
  preResolvedShell?: Awaited<ReturnType<typeof resolveTrackShell>>
): Promise<void> {
  const userId = ctx.from?.id;
  const chatId = ctx.chat?.id;
  if (!userId || !chatId) return;

  const shell = preResolvedShell ?? (await resolveTrackShell(ctx));
  if (shell.shell === "yopiq") {
    if (shell.reason === "group_disabled") {
      await replyGroupDisabledOnce(ctx);
    } else {
      await replyPrivateNotParticipant(ctx, shell.reason);
    }
    return;
  }

  if (ctx.chat?.type !== "private") {
    const botUsername = ctx.me?.username;
    if (botUsername) {
      await ctx.reply(
        "📊 Shaxsiy va guruh statistikangizni ko‘rish uchun bot bilan shaxsiy chatda oching:",
        {
          reply_markup: {
            inline_keyboard: [
              [
                {
                  text: "📊 Mening natijalarimni ochish",
                  url: `https://t.me/${botUsername}?start=natijalar`,
                },
              ],
            ],
          },
        }
      );
    } else {
      await ctx.reply("📊 Shaxsiy va guruh natijalaringizni ko‘rish uchun botga shaxsiy chatda /natijalar yuboring.");
    }
    return;
  }

  if (shell.shell !== "kurs") {
    if (shell.hasPublicPrivateAccess) {
      await ctx.reply(
        "📊 <b>/natijalar statistikasi</b> hozircha yopiq kurs o‘quvchilari uchun mo‘ljallangan.\n\n" +
          "O‘zingizdagi test kodini shu chatga yuborib yechishingiz mumkin.",
        {
          parse_mode: "HTML",
          reply_markup: {
            inline_keyboard: [[{ text: "📢 Test kodlari (@jdaquizkod)", url: "https://t.me/jdaquizkod" }]],
          },
        }
      );
      return;
    }
    await replyPrivateNotParticipant(ctx, "not_participant");
    return;
  }

  const [rawReport, settings] = await Promise.all([
    getStudentProgressReport(userId, { attemptsLimit: 200 }),
    getBotSettings(),
  ]);
  const report = applyRestrictionsToStudentReport(rawReport, shell.allowedQuizIdsByTrack);
  const displayTracks = resolveDisplayTracks(shell.allowedTracks, settings);
  const payload = buildStatsHomePayload(report, displayTracks, settings);
  await ctx.reply(payload.text, {
    parse_mode: "HTML",
    reply_markup: payload.reply_markup,
  });
}

/**
 * Guruhlarda /reyting yoki /top buyrug'i — shu guruhda o'tkazilgan testlar bo'yicha Top-10 peshqadamlar
 */
export async function handleGroupLeaderboardCommand(ctx: Context): Promise<void> {
  const chatId = ctx.chat?.id;
  if (!chatId) return;

  if (ctx.chat?.type === "private") {
    await handleMyStatsCommand(ctx);
    return;
  }

  const shell = await resolveTrackShell(ctx);
  if (shell.shell === "yopiq") {
    if (shell.reason === "group_disabled") {
      await replyGroupDisabledOnce(ctx);
    }
    return;
  }

  const lb = await getGroupAggregateLeaderboard(
    chatId,
    10,
    shell.shell === "kurs" ? shell.trackId : undefined
  );
  const groupTitle = escapeHtml(((ctx.chat as any)?.title || "Guruh").trim());

  const lines: string[] = [];
  lines.push(`🏆 <b>${groupTitle} — Top-10 peshqadamlar</b>`);
  if (shell.shell === "kurs" && shell.cohortLabel) {
    lines.push(`📍 <i>Oqim: ${escapeHtml(shell.cohortLabel)}</i>`);
  }
  lines.push("");

  if (lb.entries.length === 0) {
    lines.push("Hozircha bu guruhda yakunlangan test natijalari yo‘q.");
    lines.push("Birinchi testni boshlang va reytingda yetakchi bo‘ling!");
  } else {
    lines.push(
      `📊 Jami o‘tkazilgan testlar: <b>${lb.totalSessions} ta</b> · Ishtirokchilar: <b>${lb.totalParticipants} nafar</b>`
    );
    lines.push("");
    const medals = ["🥇", "🥈", "🥉"];
    for (const row of lb.entries) {
      const prefix = row.rank <= 3 ? medals[row.rank - 1] : `<b>${row.rank}.</b>`;
      const nameStr = escapeHtml(trimLabel(row.firstName, 26));
      lines.push(
        `${prefix} <b>${nameStr}</b> — <b>${row.totalScore}</b> ball (${row.avgPercentage}% · ${row.attemptsCount} ta test)`
      );
    }
  }

  const keyboard =
    shell.shell === "kurs"
      ? [[{ text: "📚 Testlar menyusi", callback_data: "m:k:home:new" }]]
      : [[{ text: "📢 Test kodlari", url: "https://t.me/jdaquizkod" }]];

  await ctx.reply(lines.join("\n"), {
    parse_mode: "HTML",
    reply_markup: { inline_keyboard: keyboard },
  });
}

/**
 * m:s:... statistik menyu callbacklarini boshqarish
 */
export async function handleStatsCallback(ctx: Context): Promise<void> {
  const data = ctx.callbackQuery?.data || "";
  if (!data.startsWith("m:s:")) return;

  const userId = ctx.from?.id;
  const chatId = ctx.chat?.id;
  if (!userId || !chatId) {
    await ctx.answerCallbackQuery().catch(() => {});
    return;
  }

  if (ctx.chat?.type !== "private") {
    await ctx.answerCallbackQuery({
      text: "📊 Shaxsiy statistika faqat bot bilan shaxsiy chatda ochiladi.",
      show_alert: true,
    }).catch(() => {});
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

  if (shell.shell !== "kurs") {
    await ctx.answerCallbackQuery({
      text: "⚠️ Bu statistika faqat kurs ishtirokchilari uchun.",
      show_alert: true,
    }).catch(() => {});
    return;
  }

  const [rawReport, settings] = await Promise.all([
    getStudentProgressReport(userId, { attemptsLimit: 200 }),
    getBotSettings(),
  ]);
  const report = applyRestrictionsToStudentReport(rawReport, shell.allowedQuizIdsByTrack);
  const displayTracks = resolveDisplayTracks(shell.allowedTracks, settings);
  const preserveMessage = shouldPreservePreviousMessage(ctx, data);
  const sendPayload = async (payload: MenuMessagePayload) => {
    if (preserveMessage) {
      await ctx.answerCallbackQuery().catch(() => {});
      await ctx.reply(payload.text, {
        parse_mode: "HTML",
        reply_markup: payload.reply_markup,
      });
    } else {
      await editOrReplyMenu(ctx, payload);
    }
  };

  if (data === "m:s:home" || data === "m:s:home:new") {
    await sendPayload(buildStatsHomePayload(report, displayTracks, settings));
    return;
  }

  if (data.startsWith("m:s:scp:")) {
    const parts = data.slice("m:s:scp:".length).split(":");
    const scopeRaw = parts[0];
    const trackRaw = parts[1] || "all";
    const scope: ResultScope | "all" =
      scopeRaw === "private" || scopeRaw === "group" ? scopeRaw : "all";
    const trackFilter: KursTrackId | "all" =
      trackRaw !== "all" && isValidKursTrackId(trackRaw) ? trackRaw : "all";
    await sendPayload(buildStatsScopePayload(report, displayTracks, scope, trackFilter));
    return;
  }

  if (data.startsWith("m:s:trk:")) {
    const parts = data.slice("m:s:trk:".length).split(":");
    const trackRaw = parts[0];
    const scopeRaw = parts[1];
    const page = Math.max(0, Number(parts[2] ?? 0) || 0);
    const trackId: KursTrackId =
      isValidKursTrackId(trackRaw) && displayTracks.includes(trackRaw)
        ? trackRaw
        : displayTracks[0] || shell.trackId;
    const scope: ResultScope | "all" =
      scopeRaw === "private" || scopeRaw === "group" ? scopeRaw : "all";
    await sendPayload(
      buildStatsTrackModulesPayload(report, displayTracks, trackId, scope, page)
    );
    return;
  }

  if (data.startsWith("m:s:weak:")) {
    const trackRaw = data.slice("m:s:weak:".length);
    const trackFilter: KursTrackId | "all" =
      trackRaw !== "all" && isValidKursTrackId(trackRaw) ? trackRaw : "all";
    await sendPayload(buildStatsWeakPayload(report, displayTracks, trackFilter));
    return;
  }

  if (data.startsWith("m:s:hist:")) {
    const parts = data.slice("m:s:hist:".length).split(":");
    const scopeRaw = parts[0];
    const page = Math.max(0, Number(parts[1] ?? 0) || 0);
    const scope: ResultScope | "all" =
      scopeRaw === "private" || scopeRaw === "group" ? scopeRaw : "all";
    await sendPayload(buildStatsHistoryPayload(report, displayTracks, scope, page));
    return;
  }

  // Noma'lum sub-route bo'lsa bosh sahifaga qaytarish
  await sendPayload(buildStatsHomePayload(report, displayTracks, settings));
}

export function getAllAvailableTracksOrder(): KursTrackId[] {
  return getAllKursTracksMeta().map((m) => m.id);
}
