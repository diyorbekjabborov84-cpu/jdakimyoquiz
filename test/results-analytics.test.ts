import assert from "node:assert/strict";
import http from "node:http";
import express from "express";
import { EnvConfig } from "../src/config/env.js";
import {
  FIRESTORE_COLLECTIONS,
  resetFirestoreState,
  setCustomFirestoreDb,
} from "../src/firebase/firestore.js";
import {
  clearKursDarslarForTest,
  loadKursDarslarFromFirestore,
} from "../src/kurs/kursRepository.js";
import { uploadKursBankToFirestore } from "../src/kurs/yuklaScript.js";
import {
  buildKursResultsCsvExport,
  escapeCsvCell,
  getCourseAnalyticsSummary,
  getStudentProgressReport,
} from "../src/kurs/progressService.js";
import { QuizManager } from "../src/quiz/quizManager.js";
import { FirestoreSessionStorage } from "../src/quiz/sessionStorage.js";
import { ParticipantScore, QuizSession } from "../src/quiz/types.js";
import { resetBotSettingsState } from "../src/settings/botSettings.js";
import { createAdminSessionToken } from "../src/server/adminAuth.js";
import { createAdminRouter } from "../src/server/adminRoutes.js";
import { ADMIN_GOOGLE_EMAIL } from "../src/server/googleAuth.js";
import { getQuizResultsList, getSessionLeaderboard } from "../src/server/resultsService.js";
import {
  addKursParticipant,
  resetShellStateForTest,
  updateKursParticipant,
} from "../src/shell/shell.js";

function createMockFirestore() {
  const collections = new Map<string, Map<string, any>>();

  const getCol = (name: string) => {
    if (!collections.has(name)) collections.set(name, new Map());
    return collections.get(name)!;
  };

  const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));

  const executeQuery = (
    colMap: Map<string, any>,
    filters: Array<{ field: string; op: string; val: any }>,
    sorts: Array<{ field: string; dir: "asc" | "desc" }>,
    cursorVals?: any[],
    limitCount?: number
  ) => {
    let items = Array.from(colMap.entries()).map(([id, d]) => ({
      id,
      data: () => clone(d),
    }));

    for (const flt of filters) {
      items = items.filter((item) => {
        const d = item.data();
        if (flt.op === "==") return d[flt.field] === flt.val;
        if (flt.op === ">=") return d[flt.field] >= flt.val;
        if (flt.op === "<=") return d[flt.field] <= flt.val;
        return true;
      });
    }

    if (sorts.length > 0) {
      items.sort((a, b) => {
        for (const s of sorts) {
          const va = s.field === "__name__" ? String(a.id) : String(a.data()[s.field] ?? "");
          const vb = s.field === "__name__" ? String(b.id) : String(b.data()[s.field] ?? "");
          if (va !== vb) return s.dir === "desc" ? (va < vb ? 1 : -1) : va > vb ? 1 : -1;
        }
        return 0;
      });
    }

    if (cursorVals && cursorVals.length > 0) {
      const idx = items.findIndex((it) => String(it.id) === String(cursorVals[0]));
      if (idx !== -1) items = items.slice(idx + 1);
    }
    if (limitCount !== undefined) items = items.slice(0, limitCount);
    return items;
  };

  const makeQuery = (
    colMap: Map<string, any>,
    filters: Array<{ field: string; op: string; val: any }> = [],
    sorts: Array<{ field: string; dir: "asc" | "desc" }> = [],
    cursorVals?: any[]
  ): any => ({
    where: (field: string, op: string, val: any) =>
      makeQuery(colMap, [...filters, { field, op, val }], [...sorts], cursorVals),
    orderBy: (field = "__name__", dir: "asc" | "desc" = "asc") =>
      makeQuery(colMap, [...filters], [...sorts, { field, dir }], cursorVals),
    startAfter: (...vals: any[]) => makeQuery(colMap, [...filters], [...sorts], vals),
    select: () => makeQuery(colMap, [...filters], [...sorts], cursorVals),
    limit: (n: number) => ({
      async get() {
        const docs = executeQuery(colMap, filters, sorts, cursorVals, n);
        return { empty: docs.length === 0, docs };
      },
    }),
    count: () => ({
      async get() {
        const docs = executeQuery(colMap, filters, sorts);
        return { data: () => ({ count: docs.length }) };
      },
    }),
    async get() {
      const docs = executeQuery(colMap, filters, sorts, cursorVals);
      return { empty: docs.length === 0, docs };
    },
  });

  const makeDocRef = (colMap: Map<string, any>, docId: string) => ({
    id: docId,
    _colMap: colMap,
    async get() {
      const exists = colMap.has(docId);
      return {
        id: docId,
        exists,
        data: () => (exists ? clone(colMap.get(docId)) : undefined),
      };
    },
    async set(data: any, opts?: { merge?: boolean }) {
      const clean = clone(data);
      if (opts?.merge && colMap.has(docId)) {
        colMap.set(docId, { ...colMap.get(docId), ...clean });
      } else {
        colMap.set(docId, clean);
      }
    },
    async delete() {
      colMap.delete(docId);
    },
  });

  return {
    collections,
    batch() {
      const ops: Array<() => Promise<void>> = [];
      return {
        set(docRef: any, data: any, opts?: { merge?: boolean }) {
          ops.push(() => docRef.set(data, opts));
        },
        async commit() {
          for (const op of ops) await op();
        },
      };
    },
    async runTransaction(fn: (tx: any) => Promise<any>) {
      const ops: Array<() => Promise<void>> = [];
      const tx = {
        get: async (docRef: any) => docRef.get(),
        set: (docRef: any, data: any, opts?: any) => {
          ops.push(() => docRef.set(data, opts));
        },
      };
      const result = await fn(tx);
      for (const op of ops) await op();
      return result;
    },
    collection: (name: string) => {
      const colMap = getCol(name);
      return {
        ...makeQuery(colMap),
        add: async (data: any) => {
          const autoId = `auto_${colMap.size + 1}`;
          colMap.set(autoId, clone(data));
          return { id: autoId };
        },
        doc: (docId: string) => makeDocRef(colMap, docId),
      };
    },
  };
}

function makeSyntheticQuestions(prefix: string, count = 4) {
  return Array.from({ length: count }, (_, idx) => ({
    id: `${prefix}_q${idx + 1}`,
    savol: `${prefix} sintetik savol #${idx + 1}`,
    variantlar: { A: "A1", B: "B2", C: "C3", D: "D4" },
    javob: "B",
    yechim: `Sintetik izoh ${idx + 1}`,
    vaqt: 20,
  }));
}

function makeSession(params: {
  sessionId: string;
  chatId: number;
  quizId: string;
  title: string;
  trackId?: "k0_ch1" | "k0_ch2" | "org_0";
  tur?: "dars" | "masala" | "nazorat";
  darsNumber?: number;
  questionsCount?: number;
}): QuizSession {
  const qCount = params.questionsCount ?? 4;
  return {
    sessionId: params.sessionId,
    chatId: params.chatId,
    quiz: {
      id: params.quizId,
      title: params.title,
      description: "Test tavsifi",
      trackId: params.trackId,
      tur: params.tur,
      darsNumber: params.darsNumber,
      passThresholdPercent: 75,
      questions: Array.from({ length: qCount }, (_, i) => ({
        id: `${params.quizId}_q${i + 1}`,
        question: `Savol #${i + 1}`,
        options: ["A", "B", "C", "D"],
        correctOptionId: 1,
        timeLimitSeconds: 20,
      })),
    },
    status: "completed",
    currentQuestionIndex: qCount,
    currentPollId: null,
    currentPollMessageId: null,
    questionStartTime: Date.now() - 10_000,
    timer: null,
    answeredUsers: new Set(),
    participants: new Map(),
    consecutiveUnansweredCount: 0,
    currentQuestionAnswered: true,
    version: 1,
  };
}

async function runTests() {
  console.log("=== 3-Bosqich: Shaxsiy/Guruh Natijalar, Progress va Analitika Testlari ===\n");

  const mockDb = createMockFirestore();
  setCustomFirestoreDb(mockDb as any);
  clearKursDarslarForTest();
  resetShellStateForTest();
  resetBotSettingsState();

  // 1. Sintetik kurs modullarini yuklash
  console.log("1. Sintetik kurs modullarini tayyorlash...");
  await uploadKursBankToFirestore(
    {
      darslar: [
        { dars: 1, mavzu: "Atom tuzilishi (Sinov)", testlar: makeSyntheticQuestions("k1_d1", 4) },
        { dars: 2, mavzu: "Kimyoviy bog'lanish (Sinov)", testlar: makeSyntheticQuestions("k1_d2", 4) },
      ],
    },
    { trackId: "k0_ch1", tur: "dars" }
  );
  await uploadKursBankToFirestore(
    {
      darslar: [
        {
          dars: 17,
          mavzu: "Eritmalar va konsentratsiya (Sinov)",
          testlar: makeSyntheticQuestions("k2_d17", 4),
        },
      ],
    },
    { trackId: "k0_ch2", tur: "dars" }
  );
  await uploadKursBankToFirestore(
    {
      dars: 1,
      nomi: "Alkanlardan masalalar (Sinov)",
      masalalar: makeSyntheticQuestions("org_m1", 4),
    },
    { trackId: "org_0", tur: "masala" }
  );
  const loadedRes = await loadKursDarslarFromFirestore();
  assert.equal(loadedRes.lessonsCount, 4);
  assert.equal(loadedRes.quizzesCount, 4);
  console.log("  ✅ 4 ta sintetik kurs moduli yuklandi");

  // 2. Shaxsiy va Guruh natijalarining alohida saqlanishi + kurs_progress idempotency
  console.log("\n2. QuizManager orqali shaxsiy/guruh natijalari va kurs_progress idempotency...");
  const qm = new QuizManager(new FirestoreSessionStorage());

  const sessionPrivD1 = makeSession({
    sessionId: "sess_priv_d1_1",
    chatId: 7001,
    quizId: "KURS_D01",
    title: "1-dars. Atom tuzilishi (Sinov)",
    trackId: "k0_ch1",
    tur: "dars",
    darsNumber: 1,
  });
  const scorePrivD1: ParticipantScore[] = [
    { userId: 7001, firstName: "Aziza", username: "aziza_chem", score: 4, totalTimeMs: 12500, answersCount: 4 },
  ];
  await qm.saveQuizResultsWithRetry(sessionPrivD1, scorePrivD1);

  // Ayni sessiya ID bilan retry (qayta yozish) attemptsCount ni oshirib yubormasligi kerak!
  await qm.saveQuizResultsWithRetry(sessionPrivD1, scorePrivD1);

  // Shaxsiy muhitda 2-urinish (boshqa sessiya ID, pastroq ball: bestPercentage 100 saqlanishi kerak!)
  const sessionPrivD1Second = makeSession({
    sessionId: "sess_priv_d1_2",
    chatId: 7001,
    quizId: "KURS_D01",
    title: "1-dars. Atom tuzilishi (Sinov)",
    trackId: "k0_ch1",
    tur: "dars",
    darsNumber: 1,
  });
  await qm.saveQuizResultsWithRetry(sessionPrivD1Second, [
    { userId: 7001, firstName: "Aziza", username: "aziza_chem", score: 2, totalTimeMs: 18000, answersCount: 4 },
  ]);

  // Ayni foydalanuvchi guruhda KURS_D01 yechsa -> group alohida kalitda saqlanadi!
  const sessionGrpD1 = makeSession({
    sessionId: "sess_grp_d1_1",
    chatId: -100555,
    quizId: "KURS_D01",
    title: "1-dars. Atom tuzilishi (Sinov)",
    trackId: "k0_ch1",
    tur: "dars",
    darsNumber: 1,
  });
  await qm.saveQuizResultsWithRetry(sessionGrpD1, [
    { userId: 7001, firstName: "Aziza", username: "aziza_chem", score: 2, totalTimeMs: 21000, answersCount: 4 },
    { userId: 7009, firstName: "Mehmon", username: undefined, score: 1, totalTimeMs: 25000, answersCount: 4 },
  ]);

  // Aziza shaxsiy chatda ORG0_M01 yechadi
  const sessionPrivOrg = makeSession({
    sessionId: "sess_priv_org_1",
    chatId: 7001,
    quizId: "ORG0_M01",
    title: "1-masala to'plam. Alkanlardan masalalar (Sinov)",
    trackId: "org_0",
    tur: "masala",
    darsNumber: 1,
  });
  await qm.saveQuizResultsWithRetry(sessionPrivOrg, [
    { userId: 7001, firstName: "Aziza", username: "aziza_chem", score: 3, totalTimeMs: 14000, answersCount: 4 },
  ]);

  // Izolatsiya: custom resultsCollectionName ishlatilganda kurs_progress ga tegmaydi!
  const qmIsolated = new QuizManager(new FirestoreSessionStorage(), "isolated_results");
  await qmIsolated.saveQuizResultsWithRetry(
    makeSession({
      sessionId: "sess_isolated_1",
      chatId: 7001,
      quizId: "KURS_D02",
      title: "2-dars",
      trackId: "k0_ch1",
      tur: "dars",
      darsNumber: 2,
    }),
    [{ userId: 7001, firstName: "Aziza", score: 4, totalTimeMs: 5000, answersCount: 4 }]
  );

  // Tekshiruvlar: quiz_results boyitilishi va kurs_progress
  const rawPrivDoc = await mockDb.collection(FIRESTORE_COLLECTIONS.RESULTS).doc("sess_priv_d1_1_7001").get();
  assert.equal(rawPrivDoc.exists, true);
  assert.equal(rawPrivDoc.data()?.scope, "private");
  assert.equal(rawPrivDoc.data()?.trackId, "k0_ch1");
  assert.equal(rawPrivDoc.data()?.tur, "dars");
  assert.equal(rawPrivDoc.data()?.darsNumber, 1);
  assert.equal(rawPrivDoc.data()?.percentage, 100);
  assert.equal(rawPrivDoc.data()?.passed, true);

  const rawGrpDoc = await mockDb.collection(FIRESTORE_COLLECTIONS.RESULTS).doc("sess_grp_d1_1_7001").get();
  assert.equal(rawGrpDoc.data()?.scope, "group");
  assert.equal(rawGrpDoc.data()?.percentage, 50);
  assert.equal(rawGrpDoc.data()?.passed, false);

  const progDoc = await mockDb.collection(FIRESTORE_COLLECTIONS.KURS_PROGRESS).doc("7001").get();
  assert.equal(progDoc.exists, true);
  const items = progDoc.data()?.items;
  assert.equal(items["private:KURS_D01"].attemptsCount, 2); // retry bilan 3 bo'lib ketmadi!
  assert.equal(items["private:KURS_D01"].bestPercentage, 100);
  assert.equal(items["private:KURS_D01"].lastPercentage, 50);
  assert.equal(items["private:KURS_D01"].passed, true);
  assert.equal(items["group:KURS_D01"].attemptsCount, 1);
  assert.equal(items["group:KURS_D01"].bestPercentage, 50);
  assert.equal(items["group:KURS_D01"].passed, false);
  assert.equal(items["private:ORG0_M01"].trackId, "org_0");
  assert.equal(items["private:KURS_D02"], undefined); // isolated collection kurs_progress ga kirmadi!
  console.log("  ✅ Shaxsiy/guruh bo'linishi, retry idempotency va izolatsiya ishladi");

  // 3. Eski (legacy) yozuvlar bilan moslik + resultsService filtrlari
  console.log("\n3. Eski quiz_results mosligi va resultsService filtrlari...");
  await mockDb.collection(FIRESTORE_COLLECTIONS.GROUPS).doc("-100555").set({
    chatId: -100555,
    title: "Yopiq Kimyo 1-Guruh",
  });
  await mockDb.collection(FIRESTORE_COLLECTIONS.USERS).doc("7001").set({
    userId: 7001,
    firstName: "Aziza",
    username: "aziza_chem",
  });

  // Eski formatdagi hujjatlar (scope, trackId, percentage, passed yo'q!)
  const twentyDaysAgoIso = new Date(Date.now() - 20 * 86_400_000).toISOString();
  await mockDb.collection(FIRESTORE_COLLECTIONS.RESULTS).doc("legacy_k02_7001").set({
    sessionId: "legacy_k02_sess",
    quizId: "K02_D17",
    chatId: -100555,
    userId: 7001,
    firstName: "Aziza",
    score: 3,
    totalQuestions: 4,
    totalTimeMs: 16000,
    answersCount: 4,
    createdAt: new Date(Date.now() - 2 * 86_400_000).toISOString(),
  });
  await mockDb.collection(FIRESTORE_COLLECTIONS.RESULTS).doc("legacy_no_date_7002").set({
    sessionId: "legacy_priv_7002",
    quizId: "KURS_D01",
    chatId: 7002,
    userId: 7002,
    firstName: "Botir",
    score: 1,
    totalQuestions: 4,
    totalTimeMs: 30000,
    answersCount: 4,
    // ataylab createdAt yo'q (eski mock yoki to'liq bo'lmagan hujjat!)
  });
  await mockDb.collection(FIRESTORE_COLLECTIONS.RESULTS).doc("legacy_asosiy_7001").set({
    sessionId: "legacy_asosiy_sess",
    quizId: "KK1_1",
    chatId: -100555,
    userId: 7001,
    firstName: "Aziza",
    score: 15,
    totalQuestions: 20,
    totalTimeMs: 50000,
    answersCount: 20,
    createdAt: twentyDaysAgoIso,
  });

  const allRes = await getQuizResultsList({});
  assert.equal(allRes.scopeCounts.all, allRes.scopeCounts.group + allRes.scopeCounts.private);
  assert.ok(allRes.scopeCounts.private >= 4); // 2 KURS_D01, 1 ORG0_M01, 1 legacy KURS_D01
  assert.ok(allRes.scopeCounts.group >= 3);
  assert.ok(allRes.quizzes.some((q) => q.id === "KURS_D01"));
  assert.ok(allRes.quizzes.some((q) => q.id === "ORG0_M01"));

  const privRes = await getQuizResultsList({ scope: "private" });
  assert.equal(privRes.sessions.every((s) => s.scope === "private"), true);
  assert.ok(privRes.sessions.some((s) => s.groupTitle === "Shaxsiy (Aziza)"));
  assert.equal(privRes.scopeCounts.group, allRes.scopeCounts.group); // scopeCounts hamma muhitlarni ko'rsatadi

  const k02Res = await getQuizResultsList({ trackId: "k0_ch2", userId: 7001 });
  assert.equal(k02Res.sessions.length, 1);
  assert.equal(k02Res.sessions[0].quizId, "K02_D17");
  assert.equal(k02Res.sessions[0].trackId, "k0_ch2");

  const lbGrp = await getSessionLeaderboard("sess_grp_d1_1");
  assert.equal(lbGrp.sessionInfo?.scope, "group");
  assert.equal(lbGrp.sessionInfo?.trackId, "k0_ch1");
  assert.equal(lbGrp.leaderboard[0].passed, false);
  assert.equal(lbGrp.leaderboard[0].accuracy, 50);
  console.log("  ✅ Eski hujjat inferensiyasi, filtrlar va scopeCounts muvaffaqiyatli ishladi");

  // 4. Talaba hisoboti, kurs analitikasi, passiv o'quvchilar va CSV formula himoyasi
  console.log("\n4. Talaba progress hisoboti, passiv o'quvchilar va CSV eksport...");
  await addKursParticipant({ userId: 7001, ism: "Aziza", tracks: ["k0_ch1", "k0_ch2", "org_0"] });
  await addKursParticipant({ userId: 7002, ism: "Botir", tracks: ["k0_ch1"] });
  // CSV formula injeksiyasini tekshirish uchun xavfli ismli ishtirokchi:
  await addKursParticipant({ userId: 7003, ism: "=CMD|'/c calc'!A0", tracks: ["k0_ch1"] });
  await addKursParticipant({ userId: 7004, ism: "Bloklangan Talaba", tracks: ["k0_ch1"] });
  await updateKursParticipant(7004, { bloklangan: true });

  const studentReport = await getStudentProgressReport(7001);
  assert.equal(studentReport.user.ism, "Aziza");
  assert.equal(studentReport.summary.private.attempts, 3); // 2x KURS_D01 + 1x ORG0_M01
  assert.equal(studentReport.summary.group.attempts, 3); // KURS_D01 + legacy K02_D17 + legacy KK1_1
  assert.equal(studentReport.summary.overall.attempts, 6);

  const d1Row = studentReport.moduleMatrix.find((m) => m.quizId === "KURS_D01");
  assert.ok(d1Row);
  assert.equal(d1Row.private?.attempts, 2);
  assert.equal(d1Row.private?.bestPercentage, 100);
  assert.equal(d1Row.private?.passed, true);
  assert.equal(d1Row.group?.attempts, 1);
  assert.equal(d1Row.group?.bestPercentage, 50);
  assert.equal(d1Row.group?.passed, false);

  const orgTrackSummary = studentReport.trackSummaries.find((t) => t.trackId === "org_0");
  assert.equal(orgTrackSummary?.totalActiveModules, 1);
  assert.equal(orgTrackSummary?.solvedPrivateCount, 1);
  assert.equal(orgTrackSummary?.solvedGroupCount, 0);
  assert.equal(orgTrackSummary?.completionPercent, 100);

  const analytics = await getCourseAnalyticsSummary({ trackId: "all", days: 14, passiveDays: 7 });
  assert.equal(analytics.kpis.totalParticipants, 3); // 7004 bloklangan chiqarilgan
  assert.equal(analytics.kpis.activeParticipantsInPeriod, 2); // 7001 (shaxsiy+guruh) va 7009 (guruhda yechgan)
  assert.equal(analytics.kpis.passiveParticipantsCount, 2); // 7002 (sanasiz) va 7003 (hech narsa yechmagan)
  assert.equal(analytics.kpis.totalAttempts, 7); // asosiy KK1_1 kurs analitikasiga kirmaydi
  assert.equal(analytics.difficultLessons.every((l) => l.trackId !== "asosiy"), true);
  assert.equal(analytics.dailyActivity.length, 14);

  const todayKey = new Date().toISOString().slice(0, 10);
  const todayPoint = analytics.dailyActivity.find((d) => d.date === todayKey);
  assert.ok(todayPoint);
  assert.equal(todayPoint.privateCount, 3);
  assert.equal(todayPoint.groupCount, 2); // sess_grp_d1_1 dagi 2 ta qator

  // Qiyin darslar: eng past o'rtacha foizli birinchi keladi!
  assert.ok(analytics.difficultLessons.length >= 3);
  for (let i = 1; i < analytics.difficultLessons.length; i++) {
    assert.ok(analytics.difficultLessons[i - 1].avgPercentage <= analytics.difficultLessons[i].avgPercentage);
  }

  // Passiv ro'yxat: 7003 (daysSinceLastActivity = null) va 7002 bor, 7001 va 7004 yo'q!
  const passiveIds = analytics.passiveParticipants.map((p) => p.userId);
  assert.ok(passiveIds.includes(7003));
  assert.ok(passiveIds.includes(7002));
  assert.equal(passiveIds.includes(7001), false);
  assert.equal(passiveIds.includes(7004), false);

  // Sanasi yo'q eski natija 1970-01-01 yoki 20000+ kun emas, null qaytarishi shart!
  const passive7002 = analytics.passiveParticipants.find((p) => p.userId === 7002);
  assert.ok(passive7002);
  assert.equal(passive7002.lastActivityAt, null);
  assert.equal(passive7002.daysSinceLastActivity, null);
  const report7002 = await getStudentProgressReport(7002);
  assert.equal(report7002.user.lastActivityAt, null);
  assert.equal(report7002.user.lastPrivateAt, null);

  // CSV formula himoyasi
  assert.equal(escapeCsvCell("=1+1"), "'=1+1");
  assert.equal(escapeCsvCell("+SUM(A1:A2)"), "'+SUM(A1:A2)");
  assert.equal(escapeCsvCell("=CMD|'/c calc'!A0"), "'=CMD|'/c calc'!A0");
  assert.equal(escapeCsvCell('=HYPERLINK("a","b")'), `"'=HYPERLINK(""a"",""b"")"`);

  const summaryCsv = await buildKursResultsCsvExport({ type: "summary" });
  assert.equal(summaryCsv.startsWith("\uFEFF"), true);
  assert.equal(summaryCsv.includes("'=CMD|'/c calc'!A0"), true);

  const attemptsCsv = await buildKursResultsCsvExport({ type: "attempts", trackId: "k0_ch1", scope: "private" });
  assert.equal(attemptsCsv.startsWith("\uFEFF"), true);
  assert.equal(attemptsCsv.includes("KURS_D01"), true);
  assert.equal(attemptsCsv.includes("K02_D17"), false);
  console.log("  ✅ Progress matritsasi, passiv o'quvchilar, qiyin darslar va CSV himoyasi tasdiqlandi");

  // 5. Admin Express HTTP Endpointlari
  console.log("\n5. Admin HTTP API endpointlari sinovi...");
  const secret = "phase3_analytics_test_secret_key_1234567890";
  const env: EnvConfig = {
    BOT_TOKEN: "123456:ABC-DEF1234ghIkl-zyx57W2v1u123ew11",
    PORT: 0,
    NODE_ENV: "test",
    ADMIN_SESSION_SECRET: secret,
  };

  const app = express();
  app.use(express.json());
  app.use("/api", createAdminRouter(env));

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const addr = server.address() as any;
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  const adminToken = createAdminSessionToken(ADMIN_GOOGLE_EMAIL, ADMIN_GOOGLE_EMAIL, secret);

  const reqJson = async (path: string) => {
    const res = await fetch(`${baseUrl}${path}`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    const text = await res.text();
    let data: any = null;
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
    return { status: res.status, headers: res.headers, data, text };
  };

  // 5.1 /api/admin/results filtrlari va validatsiya
  const apiResPriv = await reqJson("/api/admin/results?scope=private&trackId=k0_ch1");
  assert.equal(apiResPriv.status, 200);
  assert.equal(apiResPriv.data.ok, true);
  assert.equal(apiResPriv.data.sessions.every((s: any) => s.scope === "private" && s.trackId === "k0_ch1"), true);

  const apiResInvalidScope = await reqJson("/api/admin/results?scope=unknown");
  assert.equal(apiResInvalidScope.status, 400);
  assert.equal(apiResInvalidScope.data.error, "INVALID_SCOPE");

  // 5.2 /api/admin/kurs/ishtirokchilar/:userId/natijalar
  const apiStudent = await reqJson("/api/admin/kurs/ishtirokchilar/7001/natijalar?trackId=k0_ch1");
  assert.equal(apiStudent.status, 200);
  assert.equal(apiStudent.data.ok, true);
  assert.equal(apiStudent.data.user.userId, 7001);
  assert.equal(apiStudent.data.moduleMatrix.every((m: any) => m.trackId === "k0_ch1"), true);

  const apiStudentBadId = await reqJson("/api/admin/kurs/ishtirokchilar/abc/natijalar");
  assert.equal(apiStudentBadId.status, 400);
  assert.equal(apiStudentBadId.data.error, "INVALID_USER_ID");

  // 5.3 /api/admin/kurs/analitika
  const apiAnalytics = await reqJson("/api/admin/kurs/analitika?days=7&passiveDays=5&trackId=k0_ch1");
  assert.equal(apiAnalytics.status, 200);
  assert.equal(apiAnalytics.data.ok, true);
  assert.equal(apiAnalytics.data.dailyActivity.length, 7);
  assert.equal(apiAnalytics.data.trackId, "k0_ch1");

  // 5.4 /api/admin/kurs/passiv
  const apiPassive = await reqJson("/api/admin/kurs/passiv?days=7");
  assert.equal(apiPassive.status, 200);
  assert.equal(apiPassive.data.ok, true);
  assert.equal(apiPassive.data.count, 2);

  // 5.5 /api/admin/kurs/eksport (fetch Response.text() BOM ni olib tashlaydi, shu bois xom baytlarni tekshiramiz)
  const apiExportRes = await fetch(`${baseUrl}/api/admin/kurs/eksport?type=attempts&trackId=k0_ch1&scope=private`, {
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(apiExportRes.status, 200);
  assert.ok(apiExportRes.headers.get("content-type")?.includes("text/csv"));
  assert.ok(apiExportRes.headers.get("content-disposition")?.includes("attachment;"));
  const exportBytes = new Uint8Array(await apiExportRes.arrayBuffer());
  assert.deepEqual(Array.from(exportBytes.slice(0, 3)), [0xef, 0xbb, 0xbf]);
  const exportCsvText = new TextDecoder("utf-8", { ignoreBOM: true }).decode(exportBytes);
  assert.equal(exportCsvText.startsWith("\uFEFF"), true);
  assert.equal(exportCsvText.includes("KURS_D01"), true);

  // 5.6 Noto'g'ri chatId validatsiyasi
  const badChatRes = await reqJson("/api/admin/results?chatId=not_a_number");
  assert.equal(badChatRes.status, 400);
  assert.equal(badChatRes.data.error, "INVALID_CHAT_ID");

  // 6. 200+ ishtirokchi sahifalash (pagination) tekshiruvi
  for (let i = 0; i < 205; i++) {
    const uid = 9000 + i;
    await mockDb.collection(FIRESTORE_COLLECTIONS.KURS_PARTICIPANTS).doc(String(uid)).set({
      userId: uid,
      ism: `Talaba ${uid}`,
      tracks: ["k0_ch1"],
      bloklangan: false,
      qoshilgan: "2026-04-01T00:00:00.000Z",
      qoshgan: "admin",
    });
  }
  const pagedAnalytics = await getCourseAnalyticsSummary({ trackId: "k0_ch1", passiveDays: 7 });
  assert.equal(pagedAnalytics.kpis.totalParticipants, 208); // 3 ta oldingi + 205 ta yangi
  assert.ok(pagedAnalytics.participantRankings.some((p) => p.userId === 9204));

  // 7. Admin ishtirokchilar cursor/hasMore mosligi va kurs_progress merge himoyasi
  const cursorPage2 = await reqJson("/api/admin/kurs/ishtirokchilar?limit=2&cursor=2");
  assert.equal(cursorPage2.status, 200);
  assert.equal(cursorPage2.data.page, 2);
  assert.equal(cursorPage2.data.hasMore, true);
  assert.equal(cursorPage2.data.nextCursor, "3");
  assert.equal(cursorPage2.data.items.length, 2);

  await mockDb.collection(FIRESTORE_COLLECTIONS.KURS_PROGRESS).doc("7099").set({
    userId: 7099,
    firstName: "Merge Sinov",
    username: null,
    lastActivityAt: new Date().toISOString(),
    lastPrivateAt: new Date().toISOString(),
    lastGroupAt: null,
    items: {
      "private:KURS_D01": {
        quizId: "KURS_D01",
        quizTitle: "1-dars",
        trackId: "k0_ch1",
        tur: "dars",
        darsNumber: 1,
        scope: "private",
        attemptsCount: 1,
        bestScore: 2,
        bestPercentage: 50,
        lastScore: 2,
        lastTotalQuestions: 4,
        lastPercentage: 50,
        lastTimeMs: 9000,
        passed: false,
        firstSolvedAt: "2026-11-29T10:00:00.000Z",
        lastSolvedAt: "2026-11-29T10:00:00.000Z",
        lastSessionId: "s_merge_old",
      },
    },
    processedSessionIds: ["s_merge_old"],
    updatedAt: "2026-11-29T10:00:00.000Z",
  });
  await mockDb.collection(FIRESTORE_COLLECTIONS.RESULTS).doc("s_merge_new_7099").set({
    sessionId: "s_merge_new",
    quizId: "KURS_D01",
    chatId: 7099,
    scope: "private",
    trackId: "k0_ch1",
    userId: 7099,
    firstName: "Merge Sinov",
    score: 4,
    totalQuestions: 4,
    percentage: 100,
    passed: true,
    totalTimeMs: 6000,
    createdAt: "2026-11-30T10:00:00.000Z",
  });
  const mergeReport = await getStudentProgressReport(7099);
  const mergedD1 = mergeReport.moduleMatrix.find((m) => m.quizId === "KURS_D01")?.private;
  assert.equal(mergedD1?.attempts, 1);
  assert.equal(mergedD1?.bestPercentage, 100);
  assert.equal(mergedD1?.passed, true);

  await new Promise<void>((resolve) => server.close(() => resolve()));
  clearKursDarslarForTest();
  resetShellStateForTest();
  resetBotSettingsState();
  resetFirestoreState();

  console.log("  ✅ Barcha Admin HTTP analitika, passiv, profil va eksport endpointlari o'tdi");
  console.log("\n🎉 BARCHA 3-BOSQICH NATIJA VA ANALITIKA TESTLARI 100% MUVAFFAQIYATLI YAKUNLANDI!");
}

runTests().catch((err) => {
  console.error("❌ 3-bosqich testida xatolik:", err);
  process.exit(1);
});
