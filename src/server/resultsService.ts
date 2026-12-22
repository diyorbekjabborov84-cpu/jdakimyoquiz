import { getFirestoreDb, FIRESTORE_COLLECTIONS } from "../firebase/firestore.js";
import { allQuizzes, getQuizById } from "../quiz/questions.js";
import {
  getKursItemByQuizId,
  getKursLessons,
  isValidKursTrackId,
  KursContentType,
  KursTrackId,
  parseKursQuizId,
} from "../kurs/kursRepository.js";
import {
  fetchRecentResultsDocs,
  inferScopeFromChatId,
  normalizeStoredResultRow,
  ResultScope,
  ResultTrackId,
} from "../kurs/progressService.js";

export interface QuizSessionItem {
  sessionId: string;
  chatId: number;
  scope: ResultScope;
  trackId: ResultTrackId;
  tur: KursContentType | null;
  groupTitle?: string;
  quizId: string;
  quizTitle: string;
  totalQuestions: number;
  participantsCount: number;
  winner?: {
    name: string;
    username: string | null;
    score: number;
  } | null;
  status: string;
  createdAt: string;
}

export interface LeaderboardEntry {
  rank: number;
  userId: number;
  name: string;
  username: string | null;
  score: number;
  totalQuestions: number;
  totalTimeSeconds: number;
  accuracy: number;
  passed?: boolean;
}

export interface ResultsListResult {
  sessions: QuizSessionItem[];
  total: number;
  scopeCounts: {
    all: number;
    group: number;
    private: number;
  };
  quizzes: Array<{ id: string; title: string }>;
}

/**
 * Guruhlar va shaxsiy chatlar kesimida o'tkazilgan barcha quiz sessiyalari ro'yxatini olish
 */
export async function getQuizResultsList(options: {
  quizId?: string;
  chatId?: number;
  userId?: number;
  scope?: ResultScope | "all";
  trackId?: ResultTrackId | "all";
  limit?: number;
}): Promise<ResultsListResult> {
  const db = getFirestoreDb();
  const limitCount = options.limit && options.limit > 0 ? Math.min(options.limit, 200) : 50;
  const scopeFilter: ResultScope | "all" =
    options.scope === "private" || options.scope === "group" ? options.scope : "all";
  const trackFilter: ResultTrackId | "all" =
    options.trackId && (options.trackId === "asosiy" || isValidKursTrackId(options.trackId))
      ? options.trackId
      : "all";
  const userIdFilter =
    options.userId && Number.isInteger(options.userId) && options.userId > 0
      ? options.userId
      : undefined;

  // Mavjud barcha quizlar ro'yxati (asosiy + yuklangan kurs modullari)
  const quizzesMap = new Map<string, string>();
  for (const q of allQuizzes) {
    quizzesMap.set(q.id, q.title);
  }
  for (const kl of getKursLessons()) {
    const title = kl.quiz?.title || kl.mavzu;
    if (!quizzesMap.has(kl.quizId)) {
      quizzesMap.set(kl.quizId, title);
    }
  }
  const availableQuizzes = Array.from(quizzesMap.entries()).map(([id, title]) => ({ id, title }));

  if (!db) {
    return {
      sessions: [],
      total: 0,
      scopeCounts: { all: 0, group: 0, private: 0 },
      quizzes: availableQuizzes,
    };
  }

  try {
    // Guruh va foydalanuvchi nomlarini tezkor topish uchun keshlar
    const groupTitles = new Map<number, string>();
    try {
      const groupSnap = await db.collection(FIRESTORE_COLLECTIONS.GROUPS).select("chatId", "title").limit(500).get();
      for (const gDoc of groupSnap.docs) {
        const gData = gDoc.data();
        if (gData.chatId) groupTitles.set(Number(gData.chatId), gData.title || `Guruh ${gData.chatId}`);
      }
    } catch {
      // Guruhlar to'plami yo'q bo'lsa davom etadi
    }

    const userNames = new Map<number, string>();
    try {
      const userSnap = await db
        .collection(FIRESTORE_COLLECTIONS.USERS)
        .select("userId", "firstName", "username")
        .limit(1000)
        .get();
      for (const uDoc of userSnap.docs) {
        const uData = uDoc.data();
        const uid = Number(uData?.userId ?? uDoc.id);
        if (Number.isFinite(uid) && uid > 0) {
          const name = uData.firstName || (uData.username ? `@${uData.username}` : "");
          if (name) userNames.set(uid, `Shaxsiy (${name})`);
        }
      }
    } catch {
      // Bot foydalanuvchilari to'plami bo'lmasa davom etadi
    }

    const formatChatDisplayTitle = (
      chatId: number,
      scope: ResultScope,
      winnerName?: string | null
    ): string => {
      if (scope === "private") {
        return (
          userNames.get(chatId) ||
          (winnerName ? `Shaxsiy (${winnerName})` : `Shaxsiy (${chatId})`)
        );
      }
      return groupTitles.get(chatId) || `Guruh ${chatId}`;
    };

    // 1. Faol yoki davom etayotgan sessiyalarni olish (SESSIONS to'plamidan)
    const activeSessions: QuizSessionItem[] = [];
    try {
      let queryRef: any = db.collection(FIRESTORE_COLLECTIONS.SESSIONS);
      if (options.chatId) {
        queryRef = queryRef.where("chatId", "==", Number(options.chatId));
      }

      const snap = await queryRef.limit(200).get();

      for (const doc of snap.docs) {
        const data = doc.data();
        const currentQuizId = data.quizData?.id || data.quiz?.id || data.quizId || "unknown";

        if (options.quizId && options.quizId !== "all" && currentQuizId !== options.quizId) {
          continue;
        }

        const chatId = Number(data.chatId);
        const scope = inferScopeFromChatId(chatId);
        const quizObj = data.quizData || data.quiz;
        const parsed = parseKursQuizId(currentQuizId);
        const kursItem = getKursItemByQuizId(currentQuizId);
        const trackId: ResultTrackId = isValidKursTrackId(quizObj?.trackId)
          ? quizObj.trackId
          : parsed?.trackId ?? "asosiy";
        const tur: KursContentType | null = quizObj?.tur ?? parsed?.tur ?? null;

        if (trackFilter !== "all" && trackId !== trackFilter) {
          continue;
        }

        const quizInfo = getQuizById(currentQuizId);
        const quizTitle =
          quizObj?.title ||
          quizInfo?.title ||
          kursItem?.quiz?.title ||
          kursItem?.mavzu ||
          currentQuizId;
        const totalQ =
          quizObj?.questions?.length ||
          quizInfo?.questions?.length ||
          kursItem?.testlarSoni ||
          20;

        let participantsCount = 0;
        let flatParticipants: any[] = [];
        let winner: { name: string; username: string | null; score: number } | null = null;

        if (Array.isArray(data.participants) && data.participants.length > 0) {
          flatParticipants = data.participants.map((p: any) => (Array.isArray(p) ? p[1] : p)).filter(Boolean);
          participantsCount = flatParticipants.length;
        } else if (data.participants && typeof data.participants === "object") {
          flatParticipants = Object.values(data.participants) as any[];
          participantsCount = flatParticipants.length;
        }

        if (userIdFilter !== undefined) {
          const hasUser = flatParticipants.some((p: any) => Number(p?.userId) === userIdFilter);
          if (!hasUser) continue;
        }

        if (flatParticipants.length > 0) {
          const sorted = [...flatParticipants].sort((a: any, b: any) => (b.score || 0) - (a.score || 0));
          if (sorted[0] && (sorted[0].firstName || sorted[0].score !== undefined)) {
            winner = {
              name: sorted[0].firstName || "Ishtirokchi",
              username: sorted[0].username || null,
              score: sorted[0].score || 0,
            };
          }
        }

        const createdAt = data.savedAt || data.updatedAt || data.createdAt || new Date().toISOString();

        activeSessions.push({
          sessionId: data.sessionId || doc.id,
          chatId,
          scope,
          trackId,
          tur,
          groupTitle: formatChatDisplayTitle(chatId, scope, winner?.name),
          quizId: currentQuizId,
          quizTitle,
          totalQuestions: totalQ,
          participantsCount,
          winner,
          status: data.status || "running",
          createdAt: typeof createdAt === "number" ? new Date(createdAt).toISOString() : String(createdAt),
        });
      }
    } catch (e: any) {
      console.warn("[ResultsService] SESSIONS to'plamini o'qishda ogohlantirish:", e?.message || e);
    }

    // 2. Tugallangan quizlar natijalarini olish (RESULTS to'plamidan)
    const finishedSessionsMap = new Map<
      string,
      {
        sessionId: string;
        chatId: number;
        scope: ResultScope;
        trackId: ResultTrackId;
        tur: KursContentType | null;
        quizId: string;
        quizTitle: string;
        totalQuestions: number;
        createdAt: string;
        results: Array<ReturnType<typeof normalizeStoredResultRow>>;
      }
    >();
    const matchedUserSessionIds = new Set<string>();

    try {
      const resultDocs = await fetchRecentResultsDocs(db, 2000, options.chatId);

      for (const doc of resultDocs) {
        const raw = doc.data();
        const sId = raw?.sessionId;
        if (!sId) continue;

        const norm = normalizeStoredResultRow(raw);

        if (options.quizId && options.quizId !== "all" && norm.quizId !== options.quizId) {
          continue;
        }
        if (trackFilter !== "all" && norm.trackId !== trackFilter) {
          continue;
        }

        if (userIdFilter !== undefined && norm.userId === userIdFilter) {
          matchedUserSessionIds.add(sId);
        }

        if (!finishedSessionsMap.has(sId)) {
          finishedSessionsMap.set(sId, {
            sessionId: sId,
            chatId: norm.chatId,
            scope: norm.scope,
            trackId: norm.trackId,
            tur: norm.tur,
            quizId: norm.quizId,
            quizTitle: norm.quizTitle,
            totalQuestions: norm.totalQuestions,
            createdAt: norm.createdAt,
            results: [],
          });
        }
        finishedSessionsMap.get(sId)!.results.push(norm);
      }
    } catch (e: any) {
      console.warn("[ResultsService] RESULTS to'plamini o'qishda ogohlantirish:", e?.message || e);
    }

    // Tugallangan sessiyalarni QuizSessionItem shakliga keltirish
    const finishedSessions: QuizSessionItem[] = [];
    for (const [sId, item] of finishedSessionsMap.entries()) {
      if (userIdFilter !== undefined && !matchedUserSessionIds.has(sId)) {
        continue;
      }

      const existing = activeSessions.find((s) => s.sessionId === sId);
      if (existing) {
        if (
          item.results.length > 0 &&
          (!existing.winner || item.results.length > existing.participantsCount)
        ) {
          const sorted = [...item.results].sort((a, b) => (b.score || 0) - (a.score || 0));
          existing.winner = {
            name: sorted[0].firstName || "Ishtirokchi",
            username: sorted[0].username || null,
            score: sorted[0].score || 0,
          };
          existing.participantsCount = item.results.length;
          existing.groupTitle = formatChatDisplayTitle(existing.chatId, existing.scope, existing.winner.name);
        }
        continue;
      }

      const sorted = [...item.results].sort((a, b) => (b.score || 0) - (a.score || 0));
      const quizInfo = getQuizById(item.quizId);
      const kursItem = getKursItemByQuizId(item.quizId);
      const quizTitle =
        item.quizTitle !== item.quizId
          ? item.quizTitle
          : quizInfo?.title || kursItem?.quiz?.title || kursItem?.mavzu || item.quizId;
      const winner = sorted[0]
        ? {
            name: sorted[0].firstName || "Ishtirokchi",
            username: sorted[0].username || null,
            score: sorted[0].score || 0,
          }
        : null;

      finishedSessions.push({
        sessionId: sId,
        chatId: item.chatId,
        scope: item.scope,
        trackId: item.trackId,
        tur: item.tur,
        groupTitle: formatChatDisplayTitle(item.chatId, item.scope, winner?.name),
        quizId: item.quizId,
        quizTitle,
        totalQuestions: item.totalQuestions,
        participantsCount: item.results.length,
        winner,
        status: "finished",
        createdAt: item.createdAt,
      });
    }

    const allSessions = [...activeSessions, ...finishedSessions];
    const scopeCounts = {
      all: allSessions.length,
      group: allSessions.filter((s) => s.scope === "group").length,
      private: allSessions.filter((s) => s.scope === "private").length,
    };

    const scopedSessions =
      scopeFilter === "all" ? allSessions : allSessions.filter((s) => s.scope === scopeFilter);

    // Sana bo'yicha eng yangilarini yuqoriga qo'yish
    scopedSessions.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

    const finalSessions = scopedSessions.slice(0, limitCount);

    return {
      sessions: finalSessions,
      total: scopedSessions.length,
      scopeCounts,
      quizzes: availableQuizzes,
    };
  } catch (err: any) {
    console.error("[ResultsService] Sessiyalar ro'yxatini olishda xatolik:", err?.message || err);
    return {
      sessions: [],
      total: 0,
      scopeCounts: { all: 0, group: 0, private: 0 },
      quizzes: availableQuizzes,
    };
  }
}

/**
 * Muayyan sessiya bo'yicha to'liq ishtirokchilar reytingini (Leaderboard) olish
 */
export async function getSessionLeaderboard(sessionId: string): Promise<{
  sessionInfo: Partial<QuizSessionItem> | null;
  leaderboard: LeaderboardEntry[];
}> {
  const db = getFirestoreDb();
  if (!db) {
    return { sessionInfo: null, leaderboard: [] };
  }

  try {
    // 1. Natijalarni RESULTS to'plamidan olish
    const resultsSnap = await db
      .collection(FIRESTORE_COLLECTIONS.RESULTS)
      .where("sessionId", "==", sessionId)
      .get();

    let rawList: any[] = [];
    if (!resultsSnap.empty) {
      rawList = resultsSnap.docs.map((d) => d.data());
    }

    // 2. Agar RESULTS da bo'lmasa, faol SESSIONS to'plamidan qidirish
    let sData: any = null;
    if (rawList.length === 0) {
      const sessionDoc = await db.collection(FIRESTORE_COLLECTIONS.SESSIONS).doc(sessionId).get();
      if (sessionDoc.exists) {
        sData = sessionDoc.data();
      } else {
        const activeSnap = await db
          .collection(FIRESTORE_COLLECTIONS.SESSIONS)
          .where("sessionId", "==", sessionId)
          .limit(1)
          .get();
        if (!activeSnap.empty) {
          sData = activeSnap.docs[0].data();
        }
      }

      if (sData?.participants) {
        if (Array.isArray(sData.participants)) {
          rawList = sData.participants.map((p: any) => (Array.isArray(p) ? p[1] : p)).filter(Boolean);
        } else if (typeof sData.participants === "object") {
          rawList = Object.values(sData.participants);
        }
      }
    }

    if (rawList.length === 0) {
      return { sessionInfo: null, leaderboard: [] };
    }

    // Saralash: ball kamayish tartibida, teng bo'lsa vaqt o'sish tartibida
    rawList.sort((a, b) => {
      if ((b.score || 0) !== (a.score || 0)) {
        return (b.score || 0) - (a.score || 0);
      }
      return (a.totalTimeMs || 0) - (b.totalTimeMs || 0);
    });

    const sample = rawList[0] || {};
    const quizId = sample.quizId || sData?.quizData?.id || sData?.quiz?.id || "unknown";
    const quizInfo = getQuizById(quizId);
    const kursItem = getKursItemByQuizId(quizId);
    const parsed = parseKursQuizId(quizId);
    const quizTitle =
      (typeof sample.quizTitle === "string" && sample.quizTitle.trim()) ||
      quizInfo?.title ||
      kursItem?.quiz?.title ||
      kursItem?.mavzu ||
      sData?.quizData?.title ||
      sData?.quiz?.title ||
      quizId;
    const totalQ =
      Number(sample.totalQuestions) ||
      quizInfo?.questions?.length ||
      kursItem?.testlarSoni ||
      20;
    const chatId = Number(sample.chatId || sData?.chatId || 0);
    const scope: ResultScope =
      sample.scope === "private" || sample.scope === "group"
        ? sample.scope
        : inferScopeFromChatId(chatId);
    const trackId: ResultTrackId = isValidKursTrackId(sample.trackId)
      ? sample.trackId
      : isValidKursTrackId(sData?.quizData?.trackId)
      ? sData.quizData.trackId
      : parsed?.trackId ?? "asosiy";
    const tur: KursContentType | null =
      sample.tur === "dars" || sample.tur === "masala" || sample.tur === "nazorat"
        ? sample.tur
        : sData?.quizData?.tur ?? parsed?.tur ?? null;
    const passThreshold =
      kursItem?.otishChegarasiFoiz ?? sData?.quizData?.passThresholdPercent ?? 75;

    const sessionInfo: Partial<QuizSessionItem> = {
      sessionId,
      chatId,
      scope,
      trackId,
      tur,
      quizId,
      quizTitle,
      totalQuestions: totalQ,
      createdAt: sample.createdAt || sData?.savedAt || sData?.createdAt || new Date().toISOString(),
    };

    const leaderboard: LeaderboardEntry[] = rawList.map((item, index) => {
      const score = item.score || 0;
      const totalTimeMs = item.totalTimeMs || 0;
      const accuracy = totalQ > 0 ? Math.round((score / totalQ) * 100) : 0;
      const passed = typeof item.passed === "boolean" ? item.passed : accuracy >= passThreshold;

      return {
        rank: index + 1,
        userId: Number(item.userId || index + 1),
        name: item.firstName || "Ishtirokchi",
        username: item.username || null,
        score,
        totalQuestions: totalQ,
        totalTimeSeconds: parseFloat((totalTimeMs / 1000).toFixed(1)),
        accuracy,
        passed,
      };
    });

    return { sessionInfo, leaderboard };
  } catch (err: any) {
    console.error(`[ResultsService] Sessiya reytingini olishda xatolik (${sessionId}):`, err?.message || err);
    return { sessionInfo: null, leaderboard: [] };
  }
}

export interface DashboardChartsData {
  activity14d: Array<{
    date: string;
    label: string;
    attempts: number;
    uniqueUsers: number;
  }>;
  topQuizzes: Array<{
    quizId: string;
    quizTitle: string;
    attempts: number;
    avgPercentage: number;
  }>;
  trackStats: Array<{
    trackId: KursTrackId;
    attempts: number;
    avgPercentage: number;
    passRate: number;
  }>;
  generatedAt: string;
}

let cachedChartsData: { data: DashboardChartsData; ts: number; dbRef: unknown } | null = null;
const CHARTS_CACHE_TTL_MS = 60_000;

export function resetDashboardChartsCacheForTest(): void {
  cachedChartsData = null;
}

/**
 * Bosh sahifa grafiklari uchun 14 kunlik faollik, TOP-5 test va kurslar kesimidagi ko'rsatkichlar
 */
export async function getDashboardChartsData(): Promise<DashboardChartsData> {
  const db = getFirestoreDb();
  const now = Date.now();
  if (
    cachedChartsData &&
    cachedChartsData.dbRef === db &&
    now - cachedChartsData.ts < CHARTS_CACHE_TTL_MS
  ) {
    return cachedChartsData.data;
  }

  // Oxirgi 14 kunlik kalendar kunlari (Toshkent UTC+5 ga yaqinlashish uchun +5h siljitish)
  const TASHKENT_OFFSET_MS = 5 * 60 * 60 * 1000;
  const days: Array<{ date: string; label: string; attempts: number; users: Set<number> }> = [];
  const dayMap = new Map<string, { date: string; label: string; attempts: number; users: Set<number> }>();
  for (let i = 13; i >= 0; i--) {
    const d = new Date(now + TASHKENT_OFFSET_MS - i * 86_400_000);
    const yyyy = d.getUTCFullYear();
    const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
    const dd = String(d.getUTCDate()).padStart(2, "0");
    const dateKey = `${yyyy}-${mm}-${dd}`;
    const entry = { date: dateKey, label: `${dd}.${mm}`, attempts: 0, users: new Set<number>() };
    days.push(entry);
    dayMap.set(dateKey, entry);
  }

  const quizMap = new Map<
    string,
    { quizId: string; quizTitle: string; attempts: number; sumPct: number }
  >();
  const trackAcc: Record<
    KursTrackId,
    { attempts: number; sumPct: number; passedCount: number }
  > = {
    k0_ch1: { attempts: 0, sumPct: 0, passedCount: 0 },
    k0_ch2: { attempts: 0, sumPct: 0, passedCount: 0 },
    org_0: { attempts: 0, sumPct: 0, passedCount: 0 },
  };

  if (db) {
    try {
      const docs = await fetchRecentResultsDocs(db, 800);
      for (const doc of docs) {
        const raw = doc.data();
        if (!raw) continue;
        const norm = normalizeStoredResultRow(raw);
        const ts = Date.parse(norm.createdAt);
        if (Number.isFinite(ts)) {
          const shifted = new Date(ts + TASHKENT_OFFSET_MS);
          const dateKey = `${shifted.getUTCFullYear()}-${String(shifted.getUTCMonth() + 1).padStart(2, "0")}-${String(shifted.getUTCDate()).padStart(2, "0")}`;
          const bucket = dayMap.get(dateKey);
          if (bucket) {
            bucket.attempts += 1;
            if (norm.userId > 0) bucket.users.add(norm.userId);
          }
        }

        const qEntry = quizMap.get(norm.quizId) || {
          quizId: norm.quizId,
          quizTitle: norm.quizTitle,
          attempts: 0,
          sumPct: 0,
        };
        qEntry.attempts += 1;
        qEntry.sumPct += norm.percentage;
        quizMap.set(norm.quizId, qEntry);

        if (isValidKursTrackId(norm.trackId)) {
          const t = trackAcc[norm.trackId];
          t.attempts += 1;
          t.sumPct += norm.percentage;
          if (norm.passed) t.passedCount += 1;
        }
      }
    } catch (err: any) {
      console.warn("[ResultsService] Dashboard charts o'qishda xatolik:", err?.message || err);
    }
  }

  const topQuizzes = Array.from(quizMap.values())
    .sort((a, b) => b.attempts - a.attempts)
    .slice(0, 5)
    .map((q) => ({
      quizId: q.quizId,
      quizTitle: q.quizTitle,
      attempts: q.attempts,
      avgPercentage: q.attempts > 0 ? Math.round(q.sumPct / q.attempts) : 0,
    }));

  const trackStats: DashboardChartsData["trackStats"] = (["k0_ch1", "k0_ch2", "org_0"] as KursTrackId[]).map(
    (trackId) => {
      const t = trackAcc[trackId];
      return {
        trackId,
        attempts: t.attempts,
        avgPercentage: t.attempts > 0 ? Math.round(t.sumPct / t.attempts) : 0,
        passRate: t.attempts > 0 ? Math.round((t.passedCount / t.attempts) * 100) : 0,
      };
    }
  );

  const data: DashboardChartsData = {
    activity14d: days.map((d) => ({
      date: d.date,
      label: d.label,
      attempts: d.attempts,
      uniqueUsers: d.users.size,
    })),
    topQuizzes,
    trackStats,
    generatedAt: new Date(now).toISOString(),
  };

  cachedChartsData = { data, ts: now, dbRef: db };
  return data;
}
