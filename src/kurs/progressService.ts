import { Firestore } from "firebase-admin/firestore";
import { FIRESTORE_COLLECTIONS, getFirestoreDb } from "../firebase/firestore.js";
import { ParticipantScore, QuizSession } from "../quiz/types.js";
import { getAllKursTracksMeta, getKursTrackMeta } from "./kursCatalog.js";
import {
  getKursItemByQuizId,
  getKursLessons,
  isValidKursTrackId,
  KursContentType,
  KursTrackId,
  parseKursQuizId,
} from "./kursRepository.js";
import { listKursParticipants } from "../shell/shell.js";

export type ResultScope = "private" | "group";
export type ResultTrackId = KursTrackId | "asosiy";

export interface EnrichedQuizResultMeta {
  scope: ResultScope;
  trackId: ResultTrackId;
  tur: KursContentType | null;
  darsNumber: number | null;
  quizTitle: string;
  passThresholdPercent: number;
}

export interface ProgressQuizSummary {
  quizId: string;
  quizTitle: string;
  trackId: ResultTrackId;
  tur: KursContentType | null;
  darsNumber: number | null;
  scope: ResultScope;
  attemptsCount: number;
  bestScore: number;
  bestPercentage: number;
  lastScore: number;
  lastTotalQuestions: number;
  lastPercentage: number;
  lastTimeMs: number;
  passed: boolean;
  firstSolvedAt: string;
  lastSolvedAt: string;
  lastSessionId: string;
}

export interface KursProgressDocument {
  userId: number;
  firstName: string;
  username: string | null;
  lastActivityAt: string;
  lastPrivateAt: string | null;
  lastGroupAt: string | null;
  items: Record<string, ProgressQuizSummary>;
  processedSessionIds: string[];
  updatedAt: string;
}

export interface ScopeAggregateStats {
  attempts: number;
  uniqueQuizzes: number;
  avgPercentage: number;
  bestPercentage: number;
  passedCount: number;
  passRate: number;
}

export interface TrackProgressSummary {
  trackId: KursTrackId;
  title: string;
  shortTitle: string;
  totalActiveModules: number;
  solvedPrivateCount: number;
  solvedGroupCount: number;
  solvedAnyCount: number;
  passedCount: number;
  avgPrivatePercentage: number;
  avgGroupPercentage: number;
  completionPercent: number;
}

export interface StudentModuleScopeSnapshot {
  attempts: number;
  bestScore: number;
  bestPercentage: number;
  lastScore: number;
  lastTotalQuestions: number;
  lastPercentage: number;
  passed: boolean;
  lastSolvedAt: string;
}

export interface StudentModuleMatrixRow {
  quizId: string;
  trackId: KursTrackId;
  tur: KursContentType;
  darsNumber: number;
  mavzu: string;
  testlarSoni: number;
  private: StudentModuleScopeSnapshot | null;
  group: StudentModuleScopeSnapshot | null;
}

export interface StudentAttemptItem {
  sessionId: string;
  quizId: string;
  quizTitle: string;
  trackId: ResultTrackId;
  tur: KursContentType | null;
  darsNumber: number | null;
  scope: ResultScope;
  chatId: number;
  score: number;
  totalQuestions: number;
  percentage: number;
  totalTimeSeconds: number;
  answersCount: number;
  passed: boolean;
  createdAt: string;
}

export interface StudentProgressReport {
  user: {
    userId: number;
    firstName: string;
    username: string | null;
    ism: string;
    tracks: KursTrackId[];
    bloklangan: boolean;
    lastActivityAt: string | null;
    lastPrivateAt: string | null;
    lastGroupAt: string | null;
  };
  summary: {
    overall: ScopeAggregateStats;
    private: ScopeAggregateStats;
    group: ScopeAggregateStats;
  };
  trackSummaries: TrackProgressSummary[];
  moduleMatrix: StudentModuleMatrixRow[];
  recentAttempts: StudentAttemptItem[];
}

export interface DifficultLessonStat {
  quizId: string;
  quizTitle: string;
  trackId: ResultTrackId;
  tur: KursContentType | null;
  darsNumber: number | null;
  attemptsCount: number;
  uniqueStudents: number;
  avgPercentage: number;
  passRate: number;
}

export interface DailyActivityPoint {
  date: string;
  total: number;
  privateCount: number;
  groupCount: number;
  uniqueStudents: number;
  avgPercentage: number;
}

export interface PassiveParticipantItem {
  userId: number;
  ism: string;
  tracks: KursTrackId[];
  lastActivityAt: string | null;
  daysSinceLastActivity: number | null;
  solvedModulesCount: number;
  privateAttempts: number;
  groupAttempts: number;
}

export interface ParticipantRankingItem {
  userId: number;
  ism: string;
  tracks: KursTrackId[];
  privateAttempts: number;
  groupAttempts: number;
  totalAttempts: number;
  solvedModulesCount: number;
  passedModulesCount: number;
  avgPercentage: number;
  lastActivityAt: string | null;
}

export interface CourseAnalyticsSummary {
  trackId: KursTrackId | "all";
  scope: ResultScope | "all";
  chatId?: number | null;
  days: number;
  passiveDays: number;
  kpis: {
    totalParticipants: number;
    activeParticipantsInPeriod: number;
    passiveParticipantsCount: number;
    totalAttempts: number;
    privateAttempts: number;
    groupAttempts: number;
    avgPercentage: number;
    passRate: number;
  };
  dailyActivity: DailyActivityPoint[];
  difficultLessons: DifficultLessonStat[];
  passiveParticipants: PassiveParticipantItem[];
  participantRankings: ParticipantRankingItem[];
}

export interface UserSolvedQuizBadge {
  bestPercentage: number;
  passed: boolean;
  attempts: number;
}

export interface GroupAggregateLeaderboardEntry {
  rank: number;
  userId: number;
  firstName: string;
  username: string | null;
  totalScore: number;
  totalQuestions: number;
  attemptsCount: number;
  avgPercentage: number;
  totalTimeSeconds: number;
}

export interface GroupAggregateLeaderboard {
  chatId: number;
  totalSessions: number;
  totalParticipants: number;
  entries: GroupAggregateLeaderboardEntry[];
}

const MAX_PROCESSED_SESSIONS = 50;
const PROGRESS_TX_CONCURRENCY = 10;

export function isValidActivityTimestamp(iso: unknown): iso is string {
  return typeof iso === "string" && iso > "1971-01-01T00:00:00.000Z";
}

/**
 * Firestore'da indeks xatosiz (composite index talab qilmasdan) eng so'nggi natijalarni olish.
 * chatId filtrsiz so'rovda createdAt DESC bo'yicha o'qiydi; bo'sh bo'lsa eski/mock yozuvlar uchun fallback qiladi.
 */
export async function fetchRecentResultsDocs(
  db: Firestore,
  maxDocs = 2000,
  chatId?: number
): Promise<any[]> {
  const col = db.collection(FIRESTORE_COLLECTIONS.RESULTS);
  if (chatId !== undefined) {
    const snap = await col.where("chatId", "==", chatId).limit(maxDocs).get();
    return snap.docs || [];
  }
  try {
    const orderedSnap = await col.orderBy("createdAt", "desc").limit(maxDocs).get();
    if (orderedSnap.docs && orderedSnap.docs.length > 0) {
      return orderedSnap.docs;
    }
  } catch {
    // MockFirestore yoki indeks yo'q holatlarda quyidagi tartibsiz fallback ishlaydi
  }
  const fallbackSnap = await col.limit(maxDocs).get();
  return fallbackSnap.docs || [];
}

async function loadAllActiveKursParticipants(trackFilter: KursTrackId | "all") {
  const collected = [];
  let page = 1;
  while (page <= 20) {
    const res = await listKursParticipants({
      trackId: trackFilter !== "all" ? trackFilter : undefined,
      limit: 200,
      page,
    }).catch(() => ({ items: [] as any[], total: 0, page, limit: 200 }));
    collected.push(...res.items);
    if (res.items.length < 200 || collected.length >= res.total) break;
    page++;
  }
  return collected.filter((p) => !p.bloklangan);
}

export function inferScopeFromChatId(chatId: number): ResultScope {
  return Number(chatId) > 0 ? "private" : "group";
}

export function resolveQuizResultMeta(session: QuizSession): EnrichedQuizResultMeta {
  const parsed = parseKursQuizId(session.quiz.id);
  const trackId: ResultTrackId =
    session.quiz.trackId && isValidKursTrackId(session.quiz.trackId)
      ? session.quiz.trackId
      : parsed?.trackId ?? "asosiy";
  const tur: KursContentType | null = session.quiz.tur ?? parsed?.tur ?? null;
  const darsNumber: number | null = session.quiz.darsNumber ?? parsed?.dars ?? null;
  const passThresholdPercent = session.quiz.passThresholdPercent ?? 75;

  return {
    scope: inferScopeFromChatId(session.chatId),
    trackId,
    tur,
    darsNumber,
    quizTitle: session.quiz.title || session.quiz.id,
    passThresholdPercent,
  };
}

export function normalizeStoredResultRow(
  raw: Record<string, any>
): {
  sessionId: string;
  quizId: string;
  quizTitle: string;
  trackId: ResultTrackId;
  tur: KursContentType | null;
  darsNumber: number | null;
  scope: ResultScope;
  chatId: number;
  userId: number;
  firstName: string;
  username: string | null;
  score: number;
  totalQuestions: number;
  percentage: number;
  totalTimeMs: number;
  answersCount: number;
  passed: boolean;
  createdAt: string;
} {
  const quizId = String(raw.quizId || "unknown");
  const parsed = parseKursQuizId(quizId);
  const loadedItem = getKursItemByQuizId(quizId);

  const chatId = Number(raw.chatId || 0);
  const scope: ResultScope =
    raw.scope === "private" || raw.scope === "group"
      ? raw.scope
      : inferScopeFromChatId(chatId);

  const trackId: ResultTrackId = isValidKursTrackId(raw.trackId)
    ? raw.trackId
    : parsed?.trackId ?? "asosiy";

  const tur: KursContentType | null =
    raw.tur === "dars" || raw.tur === "masala" || raw.tur === "nazorat"
      ? raw.tur
      : parsed?.tur ?? null;

  const darsNumber: number | null =
    typeof raw.darsNumber === "number"
      ? raw.darsNumber
      : parsed?.dars ?? null;

  const totalQuestions = Number(raw.totalQuestions) || loadedItem?.testlarSoni || 20;
  const score = Number(raw.score) || 0;
  const percentage =
    typeof raw.percentage === "number"
      ? raw.percentage
      : totalQuestions > 0
      ? Math.round((score / totalQuestions) * 100)
      : 0;
  const passThreshold = loadedItem?.otishChegarasiFoiz ?? 75;
  const passed =
    typeof raw.passed === "boolean" ? raw.passed : percentage >= passThreshold;

  const quizTitle =
    (typeof raw.quizTitle === "string" && raw.quizTitle.trim()) ||
    loadedItem?.quiz?.title ||
    loadedItem?.mavzu ||
    quizId;

  return {
    sessionId: String(raw.sessionId || ""),
    quizId,
    quizTitle,
    trackId,
    tur,
    darsNumber,
    scope,
    chatId,
    userId: Number(raw.userId || 0),
    firstName: typeof raw.firstName === "string" && raw.firstName ? raw.firstName : "Ishtirokchi",
    username: typeof raw.username === "string" && raw.username ? raw.username : null,
    score,
    totalQuestions,
    percentage,
    totalTimeMs: Number(raw.totalTimeMs) || 0,
    answersCount: Number(raw.answersCount) || 0,
    passed,
    createdAt: typeof raw.createdAt === "string" ? raw.createdAt : new Date(0).toISOString(),
  };
}

function mergeItemSummary(
  existing: ProgressQuizSummary | undefined,
  params: {
    meta: EnrichedQuizResultMeta;
    session: QuizSession;
    participant: ParticipantScore;
    percentage: number;
    passed: boolean;
    nowIso: string;
  }
): ProgressQuizSummary {
  const { meta, session, participant, percentage, passed, nowIso } = params;
  const totalQ = session.quiz.questions.length;
  const alreadyRecordedSameSession = existing?.lastSessionId === session.sessionId;

  if (!existing) {
    return {
      quizId: session.quiz.id,
      quizTitle: meta.quizTitle,
      trackId: meta.trackId,
      tur: meta.tur,
      darsNumber: meta.darsNumber,
      scope: meta.scope,
      attemptsCount: 1,
      bestScore: participant.score,
      bestPercentage: percentage,
      lastScore: participant.score,
      lastTotalQuestions: totalQ,
      lastPercentage: percentage,
      lastTimeMs: participant.totalTimeMs,
      passed,
      firstSolvedAt: nowIso,
      lastSolvedAt: nowIso,
      lastSessionId: session.sessionId,
    };
  }

  return {
    quizId: session.quiz.id,
    quizTitle: meta.quizTitle || existing.quizTitle,
    trackId: meta.trackId,
    tur: meta.tur,
    darsNumber: meta.darsNumber,
    scope: meta.scope,
    attemptsCount: alreadyRecordedSameSession
      ? existing.attemptsCount
      : existing.attemptsCount + 1,
    bestScore: Math.max(existing.bestScore || 0, participant.score),
    bestPercentage: Math.max(existing.bestPercentage || 0, percentage),
    lastScore: participant.score,
    lastTotalQuestions: totalQ,
    lastPercentage: percentage,
    lastTimeMs: participant.totalTimeMs,
    passed: Boolean(existing.passed || passed),
    firstSolvedAt: existing.firstSolvedAt || nowIso,
    lastSolvedAt: nowIso,
    lastSessionId: session.sessionId,
  };
}

/**
 * Har bir ishtirokchi uchun `kurs_progress/{userId}` profilini idempotent yangilash.
 * Retry yoki takroriy chaqiruvlarda `processedSessionIds` / `lastSessionId` orqali
 * urinishlar soni ikki marta ko'paymaydi.
 */
export async function recordSessionProgressToFirestore(
  db: Firestore,
  session: QuizSession,
  leaderboard: ParticipantScore[],
  nowIso: string
): Promise<void> {
  if (!db || leaderboard.length === 0) return;

  const meta = resolveQuizResultMeta(session);
  const totalQ = session.quiz.questions.length;
  const itemKey = `${meta.scope}:${session.quiz.id}`;
  const colRef = db.collection(FIRESTORE_COLLECTIONS.KURS_PROGRESS);

  // Bir userId uchun parallel tranzaksiyalar to'qnashmasligi uchun noyob ro'yxat:
  const uniqueParticipants = Array.from(
    new Map(leaderboard.map((p) => [p.userId, p])).values()
  );

  const updateOneParticipant = async (p: ParticipantScore) => {
    const docRef = colRef.doc(String(p.userId));
    const percentage = totalQ > 0 ? Math.round((p.score / totalQ) * 100) : 0;
    const passed = percentage >= meta.passThresholdPercent;

    const applyUpdate = (existingData: Record<string, any> | undefined): KursProgressDocument => {
      const prevItems: Record<string, ProgressQuizSummary> =
        existingData?.items && typeof existingData.items === "object"
          ? { ...existingData.items }
          : {};
      const prevSessionIds: string[] = Array.isArray(existingData?.processedSessionIds)
        ? existingData.processedSessionIds.filter((s: unknown) => typeof s === "string")
        : [];
      const alreadyProcessed = prevSessionIds.includes(session.sessionId);
      const prevEntry = prevItems[itemKey];

      const effectivePrevEntry =
        alreadyProcessed && prevEntry && prevEntry.lastSessionId !== session.sessionId
          ? { ...prevEntry, lastSessionId: session.sessionId }
          : prevEntry;

      prevItems[itemKey] = mergeItemSummary(effectivePrevEntry, {
        meta,
        session,
        participant: p,
        percentage,
        passed,
        nowIso,
      });

      const nextProcessed = alreadyProcessed
        ? prevSessionIds
        : [...prevSessionIds, session.sessionId].slice(-MAX_PROCESSED_SESSIONS);

      return {
        userId: p.userId,
        firstName: p.firstName || existingData?.firstName || "Ishtirokchi",
        username: p.username || existingData?.username || null,
        lastActivityAt: nowIso,
        lastPrivateAt:
          meta.scope === "private" ? nowIso : existingData?.lastPrivateAt || null,
        lastGroupAt: meta.scope === "group" ? nowIso : existingData?.lastGroupAt || null,
        items: prevItems,
        processedSessionIds: nextProcessed,
        updatedAt: nowIso,
      };
    };

    if (typeof (db as any).runTransaction === "function") {
      await (db as any).runTransaction(async (tx: any) => {
        const snap = await tx.get(docRef);
        const updated = applyUpdate(snap.exists ? snap.data() : undefined);
        tx.set(docRef, updated, { merge: false });
      });
    } else {
      const snap = await docRef.get();
      const updated = applyUpdate(snap.exists ? snap.data() : undefined);
      await docRef.set(updated, { merge: false });
    }
  };

  for (let i = 0; i < uniqueParticipants.length; i += PROGRESS_TX_CONCURRENCY) {
    const chunk = uniqueParticipants.slice(i, i + PROGRESS_TX_CONCURRENCY);
    await Promise.all(chunk.map(updateOneParticipant));
  }
}

function summarizeAttempts(attempts: StudentAttemptItem[]): ScopeAggregateStats {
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

  let pctSum = 0;
  let bestPct = 0;
  let passedAttempts = 0;
  const uniqueQuizzes = new Set<string>();

  for (const a of attempts) {
    pctSum += a.percentage;
    if (a.percentage > bestPct) bestPct = a.percentage;
    if (a.passed) passedAttempts++;
    uniqueQuizzes.add(a.quizId);
  }

  return {
    attempts: attempts.length,
    uniqueQuizzes: uniqueQuizzes.size,
    avgPercentage: Math.round(pctSum / attempts.length),
    bestPercentage: bestPct,
    passedCount: passedAttempts,
    passRate: Math.round((passedAttempts / attempts.length) * 100),
  };
}

function toSnapshotFromAttempt(
  acc: StudentModuleScopeSnapshot | null,
  att: StudentAttemptItem
): StudentModuleScopeSnapshot {
  if (!acc) {
    return {
      attempts: 1,
      bestScore: att.score,
      bestPercentage: att.percentage,
      lastScore: att.score,
      lastTotalQuestions: att.totalQuestions,
      lastPercentage: att.percentage,
      passed: att.passed,
      lastSolvedAt: att.createdAt,
    };
  }
  const isNewer = att.createdAt >= acc.lastSolvedAt;
  return {
    attempts: acc.attempts + 1,
    bestScore: Math.max(acc.bestScore, att.score),
    bestPercentage: Math.max(acc.bestPercentage, att.percentage),
    lastScore: isNewer ? att.score : acc.lastScore,
    lastTotalQuestions: isNewer ? att.totalQuestions : acc.lastTotalQuestions,
    lastPercentage: isNewer ? att.percentage : acc.lastPercentage,
    passed: acc.passed || att.passed,
    lastSolvedAt: isNewer ? att.createdAt : acc.lastSolvedAt,
  };
}

/**
 * Talabaning to'liq shaxsiy va guruh natijalari profili, modullar matritsasi va urinishlar tarixi.
 * Eski `quiz_results` yozuvlarini ham `kurs_progress` bilan birlashtirib beradi.
 */
export async function getStudentProgressReport(
  userId: number,
  options?: {
    scope?: ResultScope | "all";
    trackId?: ResultTrackId | "all";
    attemptsLimit?: number;
  }
): Promise<StudentProgressReport> {
  const numUserId = Number(userId);
  const scopeFilter = options?.scope || "all";
  const trackFilter = options?.trackId || "all";
  const attemptsLimit = Math.min(Math.max(options?.attemptsLimit || 50, 1), 200);

  const db = getFirestoreDb();
  let progressDoc: Partial<KursProgressDocument> | null = null;
  let participantDoc: Record<string, any> | null = null;
  let botUserDoc: Record<string, any> | null = null;
  let rawFallbackFirstName = "";
  let rawFallbackUsername: string | null = null;
  let rawFallbackAt = "";
  const rawResultAttempts: StudentAttemptItem[] = [];

  if (db) {
    const [progSnap, partSnap, userSnap, resultsSnap] = await Promise.all([
      db
        .collection(FIRESTORE_COLLECTIONS.KURS_PROGRESS)
        .doc(String(numUserId))
        .get()
        .catch(() => null),
      db
        .collection(FIRESTORE_COLLECTIONS.KURS_PARTICIPANTS)
        .doc(String(numUserId))
        .get()
        .catch(() => null),
      db
        .collection(FIRESTORE_COLLECTIONS.USERS)
        .doc(String(numUserId))
        .get()
        .catch(() => null),
      db
        .collection(FIRESTORE_COLLECTIONS.RESULTS)
        .where("userId", "==", numUserId)
        .limit(500)
        .get()
        .catch(() => null),
    ]);

    if (progSnap && progSnap.exists) {
      progressDoc = progSnap.data() as KursProgressDocument;
    }
    if (partSnap && partSnap.exists && !partSnap.data()?.deleted) {
      participantDoc = partSnap.data() || null;
    }
    if (userSnap && userSnap.exists) {
      botUserDoc = userSnap.data() || null;
    }
    if (resultsSnap && resultsSnap.docs) {
      for (const doc of resultsSnap.docs) {
        const norm = normalizeStoredResultRow(doc.data() || {});
        if (!rawFallbackAt || norm.createdAt >= rawFallbackAt) {
          if (norm.firstName && norm.firstName !== "Ishtirokchi") rawFallbackFirstName = norm.firstName;
          if (norm.username) rawFallbackUsername = norm.username;
          rawFallbackAt = norm.createdAt;
        }
        rawResultAttempts.push({
          sessionId: norm.sessionId,
          quizId: norm.quizId,
          quizTitle: norm.quizTitle,
          trackId: norm.trackId,
          tur: norm.tur,
          darsNumber: norm.darsNumber,
          scope: norm.scope,
          chatId: norm.chatId,
          score: norm.score,
          totalQuestions: norm.totalQuestions,
          percentage: norm.percentage,
          totalTimeSeconds: parseFloat((norm.totalTimeMs / 1000).toFixed(1)),
          answersCount: norm.answersCount,
          passed: norm.passed,
          createdAt: norm.createdAt,
        });
      }
    }
  }

  rawResultAttempts.sort((a, b) => b.createdAt.localeCompare(a.createdAt));

  // Scope va Track matritsasi uchun `kurs_progress.items` + raw `quiz_results` ni birlashtirish
  const itemSnapshotMap = new Map<string, StudentModuleScopeSnapshot>();

  if (progressDoc?.items) {
    for (const [key, item] of Object.entries(progressDoc.items)) {
      itemSnapshotMap.set(key, {
        attempts: item.attemptsCount || 1,
        bestScore: item.bestScore || 0,
        bestPercentage: item.bestPercentage || 0,
        lastScore: item.lastScore || 0,
        lastTotalQuestions: item.lastTotalQuestions || 20,
        lastPercentage: item.lastPercentage || 0,
        passed: Boolean(item.passed),
        lastSolvedAt: item.lastSolvedAt || "",
      });
    }
  }

  // Raw attempts dan eski (kurs_progress yo'q paytdagi) yozuvlarni qo'shamiz
  const rawAggMap = new Map<string, StudentModuleScopeSnapshot>();
  for (const att of rawResultAttempts) {
    const key = `${att.scope}:${att.quizId}`;
    rawAggMap.set(key, toSnapshotFromAttempt(rawAggMap.get(key) || null, att));
  }
  for (const [key, snap] of rawAggMap.entries()) {
    const existing = itemSnapshotMap.get(key);
    if (!existing) {
      itemSnapshotMap.set(key, snap);
      continue;
    }
    const useNewerRaw = snap.lastSolvedAt >= existing.lastSolvedAt;
    itemSnapshotMap.set(key, {
      attempts: Math.max(existing.attempts, snap.attempts),
      bestScore: Math.max(existing.bestScore, snap.bestScore),
      bestPercentage: Math.max(existing.bestPercentage, snap.bestPercentage),
      lastScore: useNewerRaw ? snap.lastScore : existing.lastScore,
      lastTotalQuestions: useNewerRaw ? snap.lastTotalQuestions : existing.lastTotalQuestions,
      lastPercentage: useNewerRaw ? snap.lastPercentage : existing.lastPercentage,
      passed: existing.passed || snap.passed,
      lastSolvedAt: useNewerRaw ? snap.lastSolvedAt : existing.lastSolvedAt,
    });
  }

  const filteredAttempts = rawResultAttempts.filter((a) => {
    if (scopeFilter !== "all" && a.scope !== scopeFilter) return false;
    if (trackFilter !== "all" && a.trackId !== trackFilter) return false;
    return true;
  });

  const trackFilteredAttempts = rawResultAttempts.filter(
    (a) => trackFilter === "all" || a.trackId === trackFilter
  );
  const privateAttempts = trackFilteredAttempts.filter((a) => a.scope === "private");
  const groupAttempts = trackFilteredAttempts.filter((a) => a.scope === "group");

  const isVisibleForReport = (quizId: string, faol?: boolean): boolean =>
    faol !== false ||
    itemSnapshotMap.has(`private:${quizId}`) ||
    itemSnapshotMap.has(`group:${quizId}`);

  const loadedModules =
    trackFilter === "asosiy"
      ? []
      : getKursLessons(
          trackFilter !== "all" && isValidKursTrackId(trackFilter)
            ? { trackId: trackFilter }
            : undefined
        ).filter((m) => m.testlarSoni > 0 && isVisibleForReport(m.quizId, m.faol));

  const moduleMatrix: StudentModuleMatrixRow[] = loadedModules.map((m) => ({
    quizId: m.quizId,
    trackId: m.trackId,
    tur: m.tur,
    darsNumber: m.dars,
    mavzu: m.mavzu,
    testlarSoni: m.testlarSoni,
    private: itemSnapshotMap.get(`private:${m.quizId}`) || null,
    group: itemSnapshotMap.get(`group:${m.quizId}`) || null,
  }));

  // Har bir track bo'yicha yig'ma statistika (yashirin va yechilmagan modullar maxrajni oshirmaydi)
  const trackSummaries: TrackProgressSummary[] = getAllKursTracksMeta().map((meta) => {
    const trackModules = getKursLessons({ trackId: meta.id }).filter(
      (m) => m.testlarSoni > 0 && isVisibleForReport(m.quizId, m.faol)
    );
    let solvedPriv = 0;
    let solvedGrp = 0;
    let solvedAny = 0;
    let passedCount = 0;
    let privPctSum = 0;
    let grpPctSum = 0;

    for (const m of trackModules) {
      const pSnap = itemSnapshotMap.get(`private:${m.quizId}`);
      const gSnap = itemSnapshotMap.get(`group:${m.quizId}`);
      if (pSnap) {
        solvedPriv++;
        privPctSum += pSnap.bestPercentage;
      }
      if (gSnap) {
        solvedGrp++;
        grpPctSum += gSnap.bestPercentage;
      }
      if (pSnap || gSnap) {
        solvedAny++;
      }
      if (pSnap?.passed || gSnap?.passed) {
        passedCount++;
      }
    }

    const totalMod = trackModules.length;
    return {
      trackId: meta.id,
      title: meta.title,
      shortTitle: meta.shortTitle,
      totalActiveModules: totalMod,
      solvedPrivateCount: solvedPriv,
      solvedGroupCount: solvedGrp,
      solvedAnyCount: solvedAny,
      passedCount,
      avgPrivatePercentage: solvedPriv > 0 ? Math.round(privPctSum / solvedPriv) : 0,
      avgGroupPercentage: solvedGrp > 0 ? Math.round(grpPctSum / solvedGrp) : 0,
      completionPercent: totalMod > 0 ? Math.round((solvedAny / totalMod) * 100) : 0,
    };
  });

  const tracks: KursTrackId[] = Array.isArray(participantDoc?.tracks)
    ? participantDoc!.tracks.filter(isValidKursTrackId)
    : participantDoc
    ? ["k0_ch1"]
    : [];

  const lastPrivateAt =
    (isValidActivityTimestamp(progressDoc?.lastPrivateAt) ? progressDoc?.lastPrivateAt : null) ||
    rawResultAttempts.find((a) => a.scope === "private" && isValidActivityTimestamp(a.createdAt))?.createdAt ||
    null;
  const lastGroupAt =
    (isValidActivityTimestamp(progressDoc?.lastGroupAt) ? progressDoc?.lastGroupAt : null) ||
    rawResultAttempts.find((a) => a.scope === "group" && isValidActivityTimestamp(a.createdAt))?.createdAt ||
    null;
  const progressActivity = isValidActivityTimestamp(progressDoc?.lastActivityAt)
    ? progressDoc?.lastActivityAt
    : null;
  const rawActivity =
    rawResultAttempts.find((a) => isValidActivityTimestamp(a.createdAt))?.createdAt || null;
  const lastActivityAt = progressActivity || rawActivity;

  return {
    user: {
      userId: numUserId,
      firstName:
        progressDoc?.firstName ||
        botUserDoc?.firstName ||
        participantDoc?.ism ||
        rawFallbackFirstName ||
        `Talaba ${numUserId}`,
      username:
        progressDoc?.username ||
        botUserDoc?.username ||
        rawFallbackUsername ||
        null,
      ism: participantDoc?.ism || progressDoc?.firstName || botUserDoc?.firstName || "",
      tracks,
      bloklangan: Boolean(participantDoc?.bloklangan),
      lastActivityAt,
      lastPrivateAt,
      lastGroupAt,
    },
    summary: {
      overall: summarizeAttempts(trackFilteredAttempts),
      private: summarizeAttempts(privateAttempts),
      group: summarizeAttempts(groupAttempts),
    },
    trackSummaries,
    moduleMatrix,
    recentAttempts: filteredAttempts.slice(0, attemptsLimit),
  };
}

/**
 * Kurs analitikasi: faol/passiv o'quvchilar, kunlik faollik va qiyin darslar reytingi
 */
export async function getCourseAnalyticsSummary(options?: {
  trackId?: KursTrackId | "all";
  scope?: ResultScope | "all";
  chatId?: number | null;
  days?: number;
  passiveDays?: number;
}): Promise<CourseAnalyticsSummary> {
  const trackFilter: KursTrackId | "all" = options?.trackId || "all";
  const scopeFilter: ResultScope | "all" = options?.scope || "all";
  const chatIdFilter: number | null =
    typeof options?.chatId === "number" && Number.isInteger(options.chatId) && options.chatId < 0
      ? options.chatId
      : null;
  const days = Math.min(Math.max(options?.days || 14, 1), 90);
  const passiveDays = Math.min(Math.max(options?.passiveDays || 7, 1), 90);

  const nowMs = Date.now();
  const periodStartIso = new Date(nowMs - days * 86_400_000).toISOString();
  const passiveCutoffMs = nowMs - passiveDays * 86_400_000;

  const db = getFirestoreDb();
  let activeParticipants = await loadAllActiveKursParticipants(trackFilter);

  const progressByUser = new Map<number, KursProgressDocument>();
  const rawResults: Array<ReturnType<typeof normalizeStoredResultRow>> = [];

  if (db) {
    const [progSnap, resultDocs] = await Promise.all([
      db.collection(FIRESTORE_COLLECTIONS.KURS_PROGRESS).limit(2000).get().catch(() => null),
      fetchRecentResultsDocs(db, 2000).catch(() => [] as any[]),
    ]);

    if (progSnap && progSnap.docs) {
      for (const d of progSnap.docs) {
        const data = d.data() as KursProgressDocument;
        const uid = Number(data?.userId ?? d.id);
        if (Number.isFinite(uid)) progressByUser.set(uid, data);
      }
    }

    const allNormalized: Array<ReturnType<typeof normalizeStoredResultRow>> = [];
    for (const d of resultDocs) {
      const norm = normalizeStoredResultRow(d.data() || {});
      if (norm.trackId === "asosiy") continue;
      if (trackFilter !== "all" && norm.trackId !== trackFilter) continue;
      allNormalized.push(norm);
    }

    if (chatIdFilter !== null) {
      const cohortUserIds = new Set<number>();
      const groupPlayerInfo = new Map<number, { firstName: string; tracks: Set<KursTrackId> }>();

      for (const p of activeParticipants) {
        if (p.cohortGroupId === chatIdFilter) {
          cohortUserIds.add(p.userId);
        }
      }
      for (const norm of allNormalized) {
        if (norm.chatId === chatIdFilter && norm.userId > 0) {
          cohortUserIds.add(norm.userId);
          const info = groupPlayerInfo.get(norm.userId) || {
            firstName: norm.firstName,
            tracks: new Set<KursTrackId>(),
          };
          if (norm.trackId !== "asosiy") info.tracks.add(norm.trackId);
          groupPlayerInfo.set(norm.userId, info);
        }
      }

      activeParticipants = activeParticipants.filter((p) => cohortUserIds.has(p.userId));
      const existingSet = new Set(activeParticipants.map((p) => p.userId));
      for (const [uid, info] of groupPlayerInfo.entries()) {
        if (!existingSet.has(uid)) {
          activeParticipants.push({
            userId: uid,
            ism: info.firstName,
            qoshilgan: "",
            qoshgan: "guruh",
            bloklangan: false,
            tracks: info.tracks.size > 0 ? Array.from(info.tracks) : ["k0_ch1"],
            cohortGroupId: chatIdFilter,
          });
        }
      }

      for (const norm of allNormalized) {
        if (scopeFilter !== "all" && norm.scope !== scopeFilter) continue;
        if (norm.scope === "group") {
          if (norm.chatId !== chatIdFilter) continue;
        } else if (!cohortUserIds.has(norm.userId)) {
          continue;
        }
        rawResults.push(norm);
      }
    } else {
      for (const norm of allNormalized) {
        if (scopeFilter !== "all" && norm.scope !== scopeFilter) continue;
        rawResults.push(norm);
      }
    }
  }

  // Kunlik faollik grafigi
  const dailyMap = new Map<
    string,
    { total: number; privateCount: number; groupCount: number; pctSum: number; users: Set<number> }
  >();
  for (let i = days - 1; i >= 0; i--) {
    const dayStr = new Date(nowMs - i * 86_400_000).toISOString().slice(0, 10);
    dailyMap.set(dayStr, {
      total: 0,
      privateCount: 0,
      groupCount: 0,
      pctSum: 0,
      users: new Set<number>(),
    });
  }

  const lessonAgg = new Map<
    string,
    {
      quizId: string;
      quizTitle: string;
      trackId: ResultTrackId;
      tur: KursContentType | null;
      darsNumber: number | null;
      attempts: number;
      pctSum: number;
      passedCount: number;
      users: Set<number>;
    }
  >();

  let totalPctSum = 0;
  let totalPassedCount = 0;
  let privateCount = 0;
  let groupCount = 0;
  const activeUsersInPeriod = new Set<number>();

  // Shaxsiy va guruh urinishlar sonini hisoblash uchun per-user yordamchi
  const userRawActivity = new Map<
    number,
    {
      lastAt: string | null;
      privAttempts: number;
      grpAttempts: number;
      pctSum: number;
      solvedSet: Set<string>;
      passedSet: Set<string>;
    }
  >();

  for (const r of rawResults) {
    totalPctSum += r.percentage;
    if (r.passed) totalPassedCount++;
    if (r.scope === "private") privateCount++;
    else groupCount++;

    if (r.createdAt >= periodStartIso) {
      activeUsersInPeriod.add(r.userId);
    }

    const dayKey = r.createdAt.slice(0, 10);
    const dayBucket = dailyMap.get(dayKey);
    if (dayBucket) {
      dayBucket.total++;
      if (r.scope === "private") dayBucket.privateCount++;
      else dayBucket.groupCount++;
      dayBucket.pctSum += r.percentage;
      dayBucket.users.add(r.userId);
    }

    const lessonEntry = lessonAgg.get(r.quizId) || {
      quizId: r.quizId,
      quizTitle: r.quizTitle,
      trackId: r.trackId,
      tur: r.tur,
      darsNumber: r.darsNumber,
      attempts: 0,
      pctSum: 0,
      passedCount: 0,
      users: new Set<number>(),
    };
    lessonEntry.attempts++;
    lessonEntry.pctSum += r.percentage;
    if (r.passed) lessonEntry.passedCount++;
    lessonEntry.users.add(r.userId);
    lessonAgg.set(r.quizId, lessonEntry);

    const ua = userRawActivity.get(r.userId) || {
      lastAt: null,
      privAttempts: 0,
      grpAttempts: 0,
      pctSum: 0,
      solvedSet: new Set<string>(),
      passedSet: new Set<string>(),
    };
    if (isValidActivityTimestamp(r.createdAt) && (!ua.lastAt || r.createdAt > ua.lastAt)) {
      ua.lastAt = r.createdAt;
    }
    if (r.scope === "private") ua.privAttempts++;
    else ua.grpAttempts++;
    ua.pctSum += r.percentage;
    ua.solvedSet.add(r.quizId);
    if (r.passed) ua.passedSet.add(r.quizId);
    userRawActivity.set(r.userId, ua);
  }

  const dailyActivity: DailyActivityPoint[] = Array.from(dailyMap.entries()).map(([date, d]) => ({
    date,
    total: d.total,
    privateCount: d.privateCount,
    groupCount: d.groupCount,
    uniqueStudents: d.users.size,
    avgPercentage: d.total > 0 ? Math.round(d.pctSum / d.total) : 0,
  }));

  const difficultLessons: DifficultLessonStat[] = Array.from(lessonAgg.values())
    .map((l) => ({
      quizId: l.quizId,
      quizTitle: l.quizTitle,
      trackId: l.trackId,
      tur: l.tur,
      darsNumber: l.darsNumber,
      attemptsCount: l.attempts,
      uniqueStudents: l.users.size,
      avgPercentage: l.attempts > 0 ? Math.round(l.pctSum / l.attempts) : 0,
      passRate: l.attempts > 0 ? Math.round((l.passedCount / l.attempts) * 100) : 0,
    }))
    .sort((a, b) => {
      if (a.avgPercentage !== b.avgPercentage) return a.avgPercentage - b.avgPercentage;
      return b.attemptsCount - a.attemptsCount;
    });

  // Passiv o'quvchilar va ishtirokchilar reytingi
  const passiveParticipants: PassiveParticipantItem[] = [];
  const participantRankings: ParticipantRankingItem[] = [];

  for (const p of activeParticipants) {
    const prog = progressByUser.get(p.userId);
    const rawUa = userRawActivity.get(p.userId);

    // Progress doc dan track/scope bo'yicha yig'ish (agar rawResults da eski/cheklangan limit bo'lsa ham)
    let privAtt = 0;
    let grpAtt = 0;
    let pctSum = 0;
    let pctCount = 0;
    const solvedSet = new Set<string>(rawUa?.solvedSet || []);
    const passedSet = new Set<string>(rawUa?.passedSet || []);
    let latestIso = rawUa?.lastAt || null;

    if (prog?.items) {
      for (const item of Object.values(prog.items)) {
        if (trackFilter !== "all" && item.trackId !== trackFilter) continue;
        if (scopeFilter !== "all" && item.scope !== scopeFilter) continue;
        // Guruh (oqim) filtri yoqilganda guruh urinishlarini faqat shu chatId dagi rawUa dan olamiz,
        // ammo shu oqim o'quvchisining shaxsiy (private) progressini yo'qotmaymiz
        if (chatIdFilter !== null && item.scope === "group") continue;
        if (item.scope === "private") privAtt += item.attemptsCount || 0;
        else grpAtt += item.attemptsCount || 0;
        pctSum += item.bestPercentage || 0;
        pctCount++;
        solvedSet.add(item.quizId);
        if (item.passed) passedSet.add(item.quizId);
        if (
          isValidActivityTimestamp(item.lastSolvedAt) &&
          (!latestIso || item.lastSolvedAt > latestIso)
        ) {
          latestIso = item.lastSolvedAt;
        }
      }
    }

    const finalPriv = Math.max(privAtt, rawUa?.privAttempts || 0);
    const finalGrp = Math.max(grpAtt, rawUa?.grpAttempts || 0);
    const totalAtt = finalPriv + finalGrp;
    const avgPct =
      rawUa && rawUa.privAttempts + rawUa.grpAttempts > 0
        ? Math.round(rawUa.pctSum / (rawUa.privAttempts + rawUa.grpAttempts))
        : pctCount > 0
        ? Math.round(pctSum / pctCount)
        : 0;

    const lastMs = latestIso ? new Date(latestIso).getTime() : NaN;
    const isPassive = !Number.isFinite(lastMs) || lastMs < passiveCutoffMs;
    const daysSince = Number.isFinite(lastMs)
      ? Math.max(0, Math.floor((nowMs - lastMs) / 86_400_000))
      : null;

    if (isPassive) {
      passiveParticipants.push({
        userId: p.userId,
        ism: p.ism || prog?.firstName || `Talaba ${p.userId}`,
        tracks: p.tracks,
        lastActivityAt: latestIso,
        daysSinceLastActivity: daysSince,
        solvedModulesCount: solvedSet.size,
        privateAttempts: finalPriv,
        groupAttempts: finalGrp,
      });
    }

    participantRankings.push({
      userId: p.userId,
      ism: p.ism || prog?.firstName || `Talaba ${p.userId}`,
      tracks: p.tracks,
      privateAttempts: finalPriv,
      groupAttempts: finalGrp,
      totalAttempts: totalAtt,
      solvedModulesCount: solvedSet.size,
      passedModulesCount: passedSet.size,
      avgPercentage: avgPct,
      lastActivityAt: latestIso,
    });
  }

  passiveParticipants.sort((a, b) => {
    if (a.daysSinceLastActivity === null && b.daysSinceLastActivity === null) return 0;
    if (a.daysSinceLastActivity === null) return -1;
    if (b.daysSinceLastActivity === null) return 1;
    return b.daysSinceLastActivity - a.daysSinceLastActivity;
  });

  participantRankings.sort((a, b) => {
    if (b.totalAttempts !== a.totalAttempts) return b.totalAttempts - a.totalAttempts;
    return b.avgPercentage - a.avgPercentage;
  });

  return {
    trackId: trackFilter,
    scope: scopeFilter,
    ...(chatIdFilter !== null ? { chatId: chatIdFilter } : {}),
    days,
    passiveDays,
    kpis: {
      totalParticipants: activeParticipants.length,
      activeParticipantsInPeriod: activeUsersInPeriod.size,
      passiveParticipantsCount: passiveParticipants.length,
      totalAttempts: rawResults.length,
      privateAttempts: privateCount,
      groupAttempts: groupCount,
      avgPercentage: rawResults.length > 0 ? Math.round(totalPctSum / rawResults.length) : 0,
      passRate: rawResults.length > 0 ? Math.round((totalPassedCount / rawResults.length) * 100) : 0,
    },
    dailyActivity,
    difficultLessons,
    passiveParticipants,
    participantRankings,
  };
}

/**
 * Excel/CSV formulalar hujumidan himoyalangan katak formatlash
 */
export function escapeCsvCell(raw: unknown): string {
  let str = raw === null || raw === undefined ? "" : String(raw);
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export async function buildKursResultsCsvExport(options?: {
  trackId?: KursTrackId | "all";
  scope?: ResultScope | "all";
  chatId?: number | null;
  type?: "summary" | "attempts";
}): Promise<string> {
  const trackFilter = options?.trackId || "all";
  const scopeFilter = options?.scope || "all";
  const chatIdFilter =
    typeof options?.chatId === "number" && Number.isInteger(options.chatId) && options.chatId < 0
      ? options.chatId
      : null;
  const exportType = options?.type || "summary";
  const BOM = "\uFEFF";

  if (exportType === "attempts") {
    const db = getFirestoreDb();
    const rows: Array<ReturnType<typeof normalizeStoredResultRow>> = [];
    if (db) {
      const resultDocs = await fetchRecentResultsDocs(db, 2000);
      const cohortUsers = new Set<number>();
      if (chatIdFilter !== null) {
        const parts = await loadAllActiveKursParticipants(trackFilter);
        for (const p of parts) {
          if (p.cohortGroupId === chatIdFilter) cohortUsers.add(p.userId);
        }
        for (const doc of resultDocs) {
          const norm = normalizeStoredResultRow(doc.data() || {});
          if (norm.chatId === chatIdFilter && norm.userId > 0) cohortUsers.add(norm.userId);
        }
      }
      for (const doc of resultDocs) {
        const norm = normalizeStoredResultRow(doc.data() || {});
        if (norm.trackId === "asosiy") continue;
        if (trackFilter !== "all" && norm.trackId !== trackFilter) continue;
        if (scopeFilter !== "all" && norm.scope !== scopeFilter) continue;
        if (chatIdFilter !== null) {
          if (norm.scope === "group" && norm.chatId !== chatIdFilter) continue;
          if (norm.scope === "private" && !cohortUsers.has(norm.userId)) continue;
        }
        rows.push(norm);
      }
    }
    rows.sort((a, b) => b.createdAt.localeCompare(a.createdAt));

    const header = [
      "Sana",
      "Sessiya ID",
      "Muhit",
      "Bo'lim",
      "Test ID",
      "Test nomi",
      "User ID",
      "Ism",
      "Username",
      "Ball",
      "Savollar",
      "Foiz (%)",
      "O'tdi",
      "Vaqt (s)",
    ];
    const lines = [header.map(escapeCsvCell).join(",")];
    for (const r of rows) {
      const trackLabel =
        r.trackId === "asosiy" ? "Asosiy" : getKursTrackMeta(r.trackId).shortTitle;
      lines.push(
        [
          isValidActivityTimestamp(r.createdAt) ? r.createdAt : "",
          r.sessionId,
          r.scope === "private" ? "Shaxsiy" : "Guruh",
          trackLabel,
          r.quizId,
          r.quizTitle,
          r.userId,
          r.firstName,
          r.username ? `@${r.username}` : "",
          r.score,
          r.totalQuestions,
          r.percentage,
          r.passed ? "Ha" : "Yo'q",
          (r.totalTimeMs / 1000).toFixed(1),
        ]
          .map(escapeCsvCell)
          .join(",")
      );
    }
    return BOM + lines.join("\r\n");
  }

  const analytics = await getCourseAnalyticsSummary({
    trackId: trackFilter,
    scope: scopeFilter,
    chatId: chatIdFilter,
  });

  const header = [
    "User ID",
    "Ism",
    "Bo'limlar",
    "Jami urinishlar",
    "Shaxsiy urinishlar",
    "Guruh urinishlar",
    "Yechilgan modullar",
    "O'tilgan modullar",
    "O'rtacha foiz (%)",
    "Oxirgi faollik",
  ];
  const lines = [header.map(escapeCsvCell).join(",")];
  for (const r of analytics.participantRankings) {
    lines.push(
      [
        r.userId,
        r.ism,
        r.tracks.join("; "),
        r.totalAttempts,
        r.privateAttempts,
        r.groupAttempts,
        r.solvedModulesCount,
        r.passedModulesCount,
        r.avgPercentage,
        r.lastActivityAt || "",
      ]
        .map(escapeCsvCell)
        .join(",")
    );
  }
  return BOM + lines.join("\r\n");
}

/**
 * Shaxsiy chat menyusida har bir dars yonida ✅/🟡/⬜ belgisini tez chiqarish uchun (1 ta hujjat o'qish!)
 */
export async function getUserSolvedStatusMap(
  userId: number
): Promise<Map<string, UserSolvedQuizBadge>> {
  const map = new Map<string, UserSolvedQuizBadge>();
  if (!Number.isInteger(userId) || userId <= 0) return map;

  const db = getFirestoreDb();
  if (!db) return map;

  try {
    const docSnap = await db
      .collection(FIRESTORE_COLLECTIONS.KURS_PROGRESS)
      .doc(String(userId))
      .get();
    if (docSnap.exists) {
      const data = docSnap.data() as KursProgressDocument | undefined;
      if (data?.items && typeof data.items === "object") {
        for (const item of Object.values(data.items)) {
          if (!item?.quizId) continue;
          const parsed = parseKursQuizId(item.quizId);
          const key = parsed ? parsed.quizId : item.quizId;
          const prev = map.get(key);
          if (!prev) {
            map.set(key, {
              bestPercentage: item.bestPercentage ?? 0,
              passed: Boolean(item.passed),
              attempts: item.attemptsCount ?? 1,
            });
          } else {
            map.set(key, {
              bestPercentage: Math.max(prev.bestPercentage, item.bestPercentage ?? 0),
              passed: Boolean(prev.passed || item.passed),
              attempts: prev.attempts + (item.attemptsCount ?? 1),
            });
          }
        }
      }
      return map;
    }

    // Zaxira: kurs_progress joriy etilishidan oldin quiz_results ga tushgan eski o'quvchi natijalarini tiklash
    const legacySnap = await db
      .collection(FIRESTORE_COLLECTIONS.RESULTS)
      .where("userId", "==", userId)
      .limit(200)
      .get();
    for (const doc of legacySnap.docs || []) {
      const norm = normalizeStoredResultRow(doc.data() || {});
      const parsed = parseKursQuizId(norm.quizId);
      if (!parsed) continue;
      const prev = map.get(parsed.quizId);
      if (!prev) {
        map.set(parsed.quizId, {
          bestPercentage: norm.percentage,
          passed: norm.passed,
          attempts: 1,
        });
      } else {
        map.set(parsed.quizId, {
          bestPercentage: Math.max(prev.bestPercentage, norm.percentage),
          passed: Boolean(prev.passed || norm.passed),
          attempts: prev.attempts + 1,
        });
      }
    }
  } catch {
    // Menyu tezligiga va barqarorligiga ta'sir qilmasin
  }
  return map;
}

/**
 * Guruhda /reyting (/top) buyrug'i uchun shu guruhdagi barcha yakunlangan testlar bo'yicha Top-N reyting
 */
export async function getGroupAggregateLeaderboard(
  chatId: number,
  limit = 10,
  trackId?: KursTrackId
): Promise<GroupAggregateLeaderboard> {
  const db = getFirestoreDb();
  if (!db || !Number.isInteger(chatId)) {
    return { chatId, totalSessions: 0, totalParticipants: 0, entries: [] };
  }

  try {
    let docs: any[] = [];
    try {
      const snap = await db
        .collection(FIRESTORE_COLLECTIONS.RESULTS)
        .where("chatId", "==", chatId)
        .limit(1000)
        .get();
      docs = snap.docs || [];
    } catch {
      const recent = await fetchRecentResultsDocs(db, 1500);
      docs = recent.filter((d) => Number(d.data()?.chatId) === chatId);
    }

    const sessionIds = new Set<string>();
    const byUser = new Map<
      number,
      {
        userId: number;
        firstName: string;
        username: string | null;
        totalScore: number;
        totalQuestions: number;
        attemptsCount: number;
        pctSum: number;
        totalTimeMs: number;
      }
    >();

    for (const d of docs) {
      const norm = normalizeStoredResultRow(d.data() || {});
      if (norm.chatId !== chatId || norm.userId <= 0) continue;
      if (trackId && norm.trackId !== trackId) continue;
      if (norm.sessionId) sessionIds.add(norm.sessionId);

      const cur = byUser.get(norm.userId) || {
        userId: norm.userId,
        firstName: norm.firstName,
        username: norm.username,
        totalScore: 0,
        totalQuestions: 0,
        attemptsCount: 0,
        pctSum: 0,
        totalTimeMs: 0,
      };
      if (norm.firstName && norm.firstName !== "Ishtirokchi") cur.firstName = norm.firstName;
      if (norm.username) cur.username = norm.username;
      cur.totalScore += norm.score;
      cur.totalQuestions += norm.totalQuestions;
      cur.attemptsCount += 1;
      cur.pctSum += norm.percentage;
      cur.totalTimeMs += norm.totalTimeMs;
      byUser.set(norm.userId, cur);
    }

    const sorted = Array.from(byUser.values()).sort((a, b) => {
      if (b.totalScore !== a.totalScore) return b.totalScore - a.totalScore;
      const avgA = a.attemptsCount > 0 ? a.pctSum / a.attemptsCount : 0;
      const avgB = b.attemptsCount > 0 ? b.pctSum / b.attemptsCount : 0;
      if (avgB !== avgA) return avgB - avgA;
      return a.totalTimeMs - b.totalTimeMs;
    });

    const entries: GroupAggregateLeaderboardEntry[] = sorted.slice(0, Math.max(1, limit)).map((u, idx) => ({
      rank: idx + 1,
      userId: u.userId,
      firstName: u.firstName || `Ishtirokchi ${u.userId}`,
      username: u.username,
      totalScore: u.totalScore,
      totalQuestions: u.totalQuestions,
      attemptsCount: u.attemptsCount,
      avgPercentage: u.attemptsCount > 0 ? Math.round(u.pctSum / u.attemptsCount) : 0,
      totalTimeSeconds: Math.round(u.totalTimeMs / 100) / 10,
    }));

    return {
      chatId,
      totalSessions: sessionIds.size,
      totalParticipants: byUser.size,
      entries,
    };
  } catch (err) {
    console.error(`[ProgressService] Guruh reytingini hisoblashda xatolik (chatId: ${chatId}):`, err);
    return { chatId, totalSessions: 0, totalParticipants: 0, entries: [] };
  }
}
