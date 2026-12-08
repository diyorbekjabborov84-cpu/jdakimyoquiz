import assert from "node:assert/strict";
import http from "node:http";
import express from "express";
import {
  setCustomFirestoreDb,
  resetFirestoreState,
  FIRESTORE_COLLECTIONS,
} from "../src/firebase/firestore.js";
import {
  clearKursDarslarForTest,
  loadKursDarslarFromFirestore,
} from "../src/kurs/kursRepository.js";
import { uploadKursBankToFirestore } from "../src/kurs/yuklaScript.js";
import { resetBotSettingsState } from "../src/settings/botSettings.js";
import {
  addKursParticipant,
  resetShellStateForTest,
  setGroupAccessConfig,
} from "../src/shell/shell.js";
import {
  getGroupAggregateLeaderboard,
  getUserSolvedStatusMap,
  recordSessionProgressToFirestore,
} from "../src/kurs/progressService.js";
import { handleStart } from "../src/bot/handlers/start.js";
import {
  handleMenuCommand,
  startQuizById,
} from "../src/bot/handlers/quiz.js";
import { handleMenuCallback } from "../src/bot/handlers/menu.js";
import { handleInlineQuery } from "../src/bot/handlers/inlineQuery.js";
import {
  handleGroupLeaderboardCommand,
  handleMyStatsCommand,
} from "../src/bot/handlers/stats.js";
import { syncBotCommands } from "../src/bot/bot.js";
import { quizManager, TelegramApiSender } from "../src/quiz/quizManager.js";
import { QuizSession } from "../src/quiz/types.js";
import { createAdminRouter } from "../src/server/adminRoutes.js";
import { createAdminSessionToken } from "../src/server/adminAuth.js";
import { ADMIN_GOOGLE_EMAIL } from "../src/server/googleAuth.js";
import { EnvConfig } from "../src/config/env.js";

// Next.js Admin BFF route handlers
import { PATCH as bffGroupAccessPatch } from "../admin/app/api/groups/[chatId]/access/route.js";
import { POST as bffGroupStartQuizPost } from "../admin/app/api/groups/[chatId]/start-quiz/route.js";
import {
  GET as bffKursLessonDetailGet,
  PATCH as bffKursLessonDetailPatch,
} from "../admin/app/api/kurs/darslar/[quizId]/route.js";
import { GET as bffKursDarslarGet } from "../admin/app/api/kurs/darslar/route.js";
import { GET as bffQuizzesGet } from "../admin/app/api/quizzes/route.js";
import { GET as bffAnalitikaGet } from "../admin/app/api/kurs/analitika/route.js";
import { GET as bffPassivGet } from "../admin/app/api/kurs/passiv/route.js";
import { GET as bffEksportGet } from "../admin/app/api/kurs/eksport/route.js";
import { GET as bffOverviewGet } from "../admin/app/api/overview/route.js";
import { GET as bffStudentNatijalarGet } from "../admin/app/api/kurs/ishtirokchilar/[userId]/natijalar/route.js";
import { updateBotSettings } from "../src/settings/botSettings.js";
import { getKursItemByQuizId } from "../src/kurs/kursRepository.js";
import { resolveTrackShell } from "../src/shell/shell.js";
import { getQuizBolimLabel } from "../admin/lib/kursMeta.js";

function createInMemoryFirestore() {
  const collections = new Map<string, Map<string, any>>();
  const getCol = (name: string) => {
    if (!collections.has(name)) collections.set(name, new Map());
    return collections.get(name)!;
  };

  const executeQuery = (
    colMap: Map<string, any>,
    filters: Array<{ field: string; op: string; val: any }>,
    sorts: Array<{ field: string; dir: "asc" | "desc" }>,
    cursorVals?: any[],
    limitCount?: number
  ) => {
    let items = Array.from(colMap.entries()).map(([id, d]) => ({
      id,
      data: () => JSON.parse(JSON.stringify(d)),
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
          if (va !== vb) {
            return s.dir === "desc" ? (va < vb ? 1 : -1) : va > vb ? 1 : -1;
          }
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

  const createQueryObject = (
    colMap: Map<string, any>,
    filters: Array<{ field: string; op: string; val: any }> = [],
    sorts: Array<{ field: string; dir: "asc" | "desc" }> = [],
    cursorVals?: any[]
  ): any => ({
    where(field: string, op: string, val: any) {
      return createQueryObject(colMap, [...filters, { field, op, val }], [...sorts], cursorVals);
    },
    orderBy(field: string = "__name__", dir: "asc" | "desc" = "asc") {
      return createQueryObject(colMap, [...filters], [...sorts, { field, dir }], cursorVals);
    },
    startAfter(...vals: any[]) {
      return createQueryObject(colMap, [...filters], [...sorts], vals);
    },
    select(..._fields: string[]) {
      return createQueryObject(colMap, [...filters], [...sorts], cursorVals);
    },
    limit(n: number) {
      return {
        async get() {
          const docs = executeQuery(colMap, filters, sorts, cursorVals, n);
          return { empty: docs.length === 0, docs };
        },
      };
    },
    count() {
      return {
        async get() {
          const docs = executeQuery(colMap, filters, sorts);
          return { data: () => ({ count: docs.length }) };
        },
      };
    },
    async get() {
      const docs = executeQuery(colMap, filters, sorts, cursorVals);
      return { empty: docs.length === 0, docs };
    },
  });

  return {
    async runTransaction(fn: (tx: any) => Promise<any>) {
      return fn({
        async get(docRef: any) {
          return docRef.get();
        },
        set(docRef: any, data: any, options?: { merge?: boolean }) {
          return docRef.set(data, options);
        },
      });
    },
    collection(colName: string) {
      const colMap = getCol(colName);
      return {
        ...createQueryObject(colMap),
        doc(id: string) {
          return {
            id,
            async get() {
              const data = colMap.get(String(id));
              return {
                id,
                exists: data !== undefined,
                data: () => (data ? JSON.parse(JSON.stringify(data)) : undefined),
              };
            },
            async set(data: any, options?: { merge?: boolean }) {
              const existing = colMap.get(String(id)) || {};
              const toSave = options?.merge ? { ...existing, ...data } : data;
              colMap.set(String(id), JSON.parse(JSON.stringify(toSave)));
            },
            async delete() {
              colMap.delete(String(id));
            },
          };
        },
        async add(data: any) {
          const id = `doc_${colMap.size + 1}_${Math.random().toString(36).slice(2, 6)}`;
          colMap.set(id, JSON.parse(JSON.stringify(data)));
          return { id };
        },
      };
    },
  };
}

class MockApi implements TelegramApiSender {
  public memberships = new Map<string, string>();
  public sentMessages: Array<{ chatId: number | string; text: string; other?: any }> = [];
  public sentPolls: Array<{
    chatId: number | string;
    question: string;
    options: string[];
    messageId: number;
    pollId: string;
  }> = [];
  public commandCalls: Array<{ commands: any[]; other?: any }> = [];
  private nextId = 1000;

  async getChatMemberCount() {
    return 25;
  }

  async getChatMember(chatId: number | string, userId: number) {
    const status = this.memberships.get(`${chatId}:${userId}`) || "left";
    return { status, user: { id: userId } };
  }

  async sendPoll(chatId: number | string, question: string, options: string[]) {
    const id = this.nextId++;
    const pollId = `p6_poll_${id}`;
    this.sentPolls.push({ chatId, question, options, messageId: id, pollId });
    return { message_id: id, poll: { id: pollId } };
  }

  async stopPoll() {
    return { is_closed: true };
  }

  async sendMessage(chatId: number | string, text: string, other?: any) {
    this.sentMessages.push({ chatId, text, other });
    return { message_id: this.nextId++, text };
  }

  async setMyCommands(commands: any[], other?: any) {
    this.commandCalls.push({ commands, other });
    return true;
  }
}

function makeCtx(opts: {
  chatId: number;
  chatType: "private" | "group" | "supergroup";
  chatTitle?: string;
  userId: number;
  firstName?: string;
  isAdmin?: boolean;
  callbackData?: string;
  text?: string;
  match?: string;
  api: MockApi;
}) {
  const replies: Array<{ text: string; other?: any }> = [];
  const edits: Array<{ text: string; other?: any }> = [];
  const alerts: Array<{ text?: string; show_alert?: boolean }> = [];
  return {
    chat: { id: opts.chatId, type: opts.chatType, title: opts.chatTitle || "Kurs Guruhi" },
    from: { id: opts.userId, first_name: opts.firstName || "Talaba" },
    me: { id: 999999, username: "jdakimyoquizbot" },
    message: { text: opts.text ?? "" },
    match: opts.match ?? "",
    callbackQuery: opts.callbackData ? { data: opts.callbackData } : undefined,
    api: opts.api,
    replies,
    edits,
    alerts,
    getChatMember: async (uid: number) => ({
      status: opts.isAdmin ? "administrator" : "member",
      user: { id: uid },
    }),
    reply: async (text: string, other?: any) => {
      replies.push({ text, other });
      return { message_id: 700 };
    },
    editMessageText: async (text: string, other?: any) => {
      edits.push({ text, other });
      return { message_id: 700 };
    },
    answerCallbackQuery: async (a?: { text?: string; show_alert?: boolean }) => {
      if (a) alerts.push(a);
    },
  } as any;
}

function makeInlineCtx(userId: number, query: string, api: MockApi) {
  let answered: any[] = [];
  return {
    from: { id: userId, first_name: "Talaba" },
    me: { username: "jdakimyoquizbot" },
    api,
    inlineQuery: { from: { id: userId }, query },
    answerInlineQuery: async (results: any[]) => {
      answered = results;
    },
    getResults: () => answered,
  } as any;
}

function makeBffReq(
  url: string,
  method = "GET",
  body?: unknown,
  cookieToken?: string | null
) {
  const h = new Headers({
    origin: "http://localhost:3000",
    host: "localhost:3000",
    ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
  });
  return {
    url,
    method,
    headers: h,
    nextUrl: new URL(url),
    cookies: {
      get: (name: string) =>
        name === "admin_session" && cookieToken ? { value: cookieToken } : undefined,
    },
    json: async () => body,
  } as any;
}

function extractInlineButtons(markup: any): Array<{ text: string; callback_data?: string }> {
  const rows: any[][] = markup?.inline_keyboard || [];
  return rows.flat();
}

function assertNoForbiddenSecretKeys(obj: unknown, pathLabel = "root"): void {
  const forbiddenKeys = new Set([
    "javob",
    "correctOptionId",
    "yechim",
    "izoh",
    "explanation",
    "SECRET_ANSWER_LEAK_MARKER",
  ]);
  if (!obj || typeof obj !== "object") {
    if (typeof obj === "string") {
      assert.ok(
        !obj.includes("SECRET_ANSWER_LEAK_MARKER"),
        `Maxfiy izoh qiymati chiqib ketdi: ${pathLabel}`
      );
    }
    return;
  }
  if (Array.isArray(obj)) {
    obj.forEach((item, idx) => assertNoForbiddenSecretKeys(item, `${pathLabel}[${idx}]`));
    return;
  }
  for (const [k, v] of Object.entries(obj)) {
    assert.ok(!forbiddenKeys.has(k), `Taqiqlangan kalit Admin API da topildi: ${pathLabel}.${k}`);
    assertNoForbiddenSecretKeys(v, `${pathLabel}.${k}`);
  }
}

function makeQuestions(prefix: string, count = 4) {
  return Array.from({ length: count }, (_, i) => ({
    id: `${prefix}_q${i + 1}`,
    savol: `${prefix} savoli #${i + 1}?`,
    variantlar: {
      A: `Variant A${i + 1}`,
      B: `Variant B${i + 1}`,
      C: `Variant C${i + 1}`,
      D: `Variant D${i + 1}`,
    },
    javob: (["A", "B", "C", "D"] as const)[i % 4],
    yechim: `SECRET_ANSWER_LEAK_MARKER_${prefix}_${i + 1}`,
  }));
}

async function runPhase6Tests() {
  console.log("🧪 6-BOSQICH: KO'P OQIMLI GURUHLAR, BOT UX VA ADMIN PANEL TESTLARI BOSHLANDI...");

  resetFirestoreState();
  clearKursDarslarForTest();
  resetBotSettingsState();
  resetShellStateForTest();

  const db = createInMemoryFirestore();
  setCustomFirestoreDb(db as any);
  const api = new MockApi();

  // 4 ta dars va 1 ta nazorat testini bazaga yuklaymiz
  await uploadKursBankToFirestore({
    darslar: [
      {
        dars: 1,
        trackId: "k0_ch1",
        tur: "dars",
        mavzu: "Kimyoga kirish va modda",
        testlar: makeQuestions("d1", 4),
        mashqlar: [
          { id: "m1_1", savol: "Fizik va kimyoviy hodisalarga 3 tadan misol yozing." },
          { id: "m1_2", savol: "Sof modda va aralashmaning farqini tushuntiring." },
        ],
      },
      {
        dars: 2,
        trackId: "k0_ch1",
        tur: "dars",
        mavzu: "Atom tuzilishi asoslari",
        testlar: makeQuestions("d2", 4),
      },
      {
        dars: 3,
        trackId: "k0_ch1",
        tur: "dars",
        mavzu: "Valentlik va oksidlanish",
        testlar: makeQuestions("d3", 4),
      },
      {
        dars: 4,
        trackId: "k0_ch1",
        tur: "dars",
        mavzu: "Molyar massa va mol",
        testlar: makeQuestions("d4", 4),
      },
      {
        dars: 1,
        trackId: "k0_ch1",
        tur: "nazorat",
        mavzu: "1-oy yakuniy nazorat",
        testlar: makeQuestions("n1", 4),
      },
    ],
  });
  await loadKursDarslarFromFirestore();

  // Guruhlarni Firestore'da yaratamiz:
  // Group A (-1009001): Eski oqim — barcha testlar ochiq (unlockedQuizIds: null)
  // Group B (-1009002): Yangi Dekabr oqimi — faqat 1 va 2-dars ochiq!
  // Group C (-1009003): Ikkinchi yangi oqim — 1 va 3-dars ochiq!
  // Group Public (-1009010): Ommaviy (asosiy) guruh
  const nowIso = new Date().toISOString();
  for (const g of [
    { chatId: -1009001, title: "Kimyo 0 dan — Eski guruh", status: "active", memberCount: 35 },
    { chatId: -1009002, title: "Kimyo 0 dan — Yangi guruh", status: "active", memberCount: 28 },
    { chatId: -1009003, title: "Kimyo 0 dan — 3-guruh", status: "active", memberCount: 22 },
    { chatId: -1009010, title: "JDA Ommaviy Viktorina", status: "active", memberCount: 50 },
  ]) {
    await db.collection(FIRESTORE_COLLECTIONS.GROUPS).doc(String(g.chatId)).set({
      ...g,
      type: "supergroup",
      mode: g.chatId === -1009010 ? "asosiy" : "kurs_k0_ch1",
      lastActivity: nowIso,
      updatedAt: nowIso,
    });
  }

  await setGroupAccessConfig(-1009001, {
    mode: "kurs_k0_ch1",
    cohortLabel: "Sentabr oqimi",
    unlockedQuizIds: null,
  });
  await setGroupAccessConfig(-1009002, {
    mode: "kurs_k0_ch1",
    cohortLabel: "Dekabr yangi oqim",
    unlockedQuizIds: ["KURS_D01", "KURS_D02"],
  });
  await setGroupAccessConfig(-1009003, {
    mode: "kurs_k0_ch1",
    cohortLabel: "Noyabr oqimi",
    unlockedQuizIds: ["KURS_D01", "KURS_D03"],
  });

  // A'zoliklar:
  // 8101 -> faqat Yangi guruh (-1009002: D01, D02)
  // 8102 -> Yangi guruh (-1009002: D01, D02) + 3-guruh (-1009003: D01, D03) => union D01, D02, D03
  // 8103 -> Yangi guruh (-1009002) + Eski guruh (-1009001: null) => barchasi ochiq!
  // 8104 -> guruhda yo'q, ammo kurs_ishtirokchilari'da cohortGroupId: -1009002 bilan biriktirilgan => D01, D02
  api.memberships.set("-1009002:8101", "member");
  api.memberships.set("-1009002:8102", "member");
  api.memberships.set("-1009003:8102", "member");
  api.memberships.set("-1009002:8103", "member");
  api.memberships.set("-1009001:8103", "member");

  await addKursParticipant({
    userId: 8104,
    ism: "Qo'lda qo'shilgan yangi oqim talabasi",
    tracks: ["k0_ch1"],
    cohortGroupId: -1009002,
  });

  // ---------------------------------------------------------------------------
  // 1. Guruh menyularida oqim izolatsiyasi
  // ---------------------------------------------------------------------------
  console.log("1. Guruh menyularida oqim izolatsiyasi...");
  const ctxGroupB = makeCtx({
    chatId: -1009002,
    chatType: "supergroup",
    chatTitle: "Kimyo 0 dan — Yangi guruh",
    userId: 8101,
    api,
  });
  await handleMenuCommand(ctxGroupB);
  assert.equal(ctxGroupB.replies.length, 1);
  const groupBReply = ctxGroupB.replies[0];
  assert.ok(groupBReply.text.includes("Dekabr yangi oqim"));
  const groupBButtons = extractInlineButtons(groupBReply.other?.reply_markup);
  assert.ok(groupBButtons.some((b) => b.text.includes("1-dars")));
  assert.ok(groupBButtons.some((b) => b.text.includes("2-dars")));
  assert.ok(!groupBButtons.some((b) => b.text.includes("3-dars")));
  assert.ok(!groupBButtons.some((b) => b.text.includes("4-dars")));
  assert.ok(!groupBButtons.some((b) => b.text.includes("Nazorat")));

  // Qulflangan 4-dars callback yuborilsa bloklanishi shart
  const ctxGroupBLockedCb = makeCtx({
    chatId: -1009002,
    chatType: "supergroup",
    userId: 8101,
    callbackData: "m:k:d:4",
    api,
  });
  await handleMenuCallback(ctxGroupBLockedCb);
  assert.ok(ctxGroupBLockedCb.alerts.some((a: any) => String(a.text).includes("🔒")));

  // Eski guruh (-1009001) esa barcha dars va nazoratlarni ko'radi
  const ctxGroupA = makeCtx({
    chatId: -1009001,
    chatType: "supergroup",
    userId: 8103,
    api,
  });
  await handleMenuCommand(ctxGroupA);
  const groupAButtons = extractInlineButtons(ctxGroupA.replies[0].other?.reply_markup);
  // Nazorat borligi sababli kategoriya tanlash menyusi chiqadi (Dars testlari (4) va Nazorat testlari (1))
  assert.ok(groupAButtons.some((b) => b.text.includes("Dars testlari (4 ta)")));
  assert.ok(groupAButtons.some((b) => b.text.includes("Nazorat testlari (1 ta)")));

  // ---------------------------------------------------------------------------
  // 2. Shaxsiy chatda guruh a'zoligiga mos ochiq testlar, union va manual cohortGroupId
  // ---------------------------------------------------------------------------
  console.log("2. Shaxsiy chat oqim cheklovi, ko'p guruhli union va manual cohortGroupId...");
  const ctxPriv8101 = makeCtx({ chatId: 8101, chatType: "private", userId: 8101, api });
  await handleStart(ctxPriv8101);
  const priv8101Btns = extractInlineButtons(ctxPriv8101.replies[0].other?.reply_markup);
  assert.ok(priv8101Btns.some((b) => b.text.includes("1-dars")));
  assert.ok(priv8101Btns.some((b) => b.text.includes("2-dars")));
  assert.ok(!priv8101Btns.some((b) => b.text.includes("3-dars")));
  assert.ok(!priv8101Btns.some((b) => b.text.includes("4-dars")));

  // 8102: Group B (D01,D02) U Group C (D01,D03) = D01, D02, D03 (D04 yopiq!)
  const ctxPriv8102 = makeCtx({ chatId: 8102, chatType: "private", userId: 8102, api });
  await handleMenuCommand(ctxPriv8102);
  const priv8102Btns = extractInlineButtons(ctxPriv8102.replies[0].other?.reply_markup);
  assert.ok(priv8102Btns.some((b) => b.text.includes("1-dars")));
  assert.ok(priv8102Btns.some((b) => b.text.includes("2-dars")));
  assert.ok(priv8102Btns.some((b) => b.text.includes("3-dars")));
  assert.ok(!priv8102Btns.some((b) => b.text.includes("4-dars")));

  // 8103: Group B + Group A (null) => barchasi ochiq!
  const ctxPriv8103 = makeCtx({ chatId: 8103, chatType: "private", userId: 8103, api });
  await handleMenuCommand(ctxPriv8103);
  const priv8103Btns = extractInlineButtons(ctxPriv8103.replies[0].other?.reply_markup);
  assert.ok(priv8103Btns.some((b) => b.text.includes("Dars testlari (4 ta)")));
  assert.ok(priv8103Btns.some((b) => b.text.includes("Nazorat testlari (1 ta)")));

  // 8104: Qo'lda cohortGroupId = -1009002 bilan qo'shilgan => faqat D01, D02
  const ctxPriv8104 = makeCtx({ chatId: 8104, chatType: "private", userId: 8104, api });
  await handleMenuCommand(ctxPriv8104);
  const priv8104Btns = extractInlineButtons(ctxPriv8104.replies[0].other?.reply_markup);
  assert.ok(priv8104Btns.some((b) => b.text.includes("1-dars")));
  assert.ok(priv8104Btns.some((b) => b.text.includes("2-dars")));
  assert.ok(!priv8104Btns.some((b) => b.text.includes("3-dars")));

  // ---------------------------------------------------------------------------
  // 3. To'g'ridan-to'g'ri /quiz_KURS_D04, @inline va /natijalar himoyasi
  // ---------------------------------------------------------------------------
  console.log("3. /quiz_<ID>, @inline va /natijalar denominator himoyasi...");
  const ctxLockedStart = makeCtx({
    chatId: 8101,
    chatType: "private",
    userId: 8101,
    text: "/quiz_KURS_D04",
    api,
  });
  await startQuizById(ctxLockedStart, "KURS_D04");
  assert.ok(ctxLockedStart.replies[0]?.text.includes("🔒"));
  assert.equal(quizManager.isQuizActive(8101), false);

  const inline8101 = makeInlineCtx(8101, "dars", api);
  await handleInlineQuery(inline8101);
  const inlineIds = inline8101.getResults().map((r: any) => String(r.id));
  assert.ok(inlineIds.some((id: string) => id.includes("KURS_D01")));
  assert.ok(inlineIds.some((id: string) => id.includes("KURS_D02")));
  assert.ok(!inlineIds.some((id: string) => id.includes("KURS_D03")));
  assert.ok(!inlineIds.some((id: string) => id.includes("KURS_D04")));

  // 8101 uchun D01 (4/4 = 100%, o'tdi) va D02 (2/4 = 50%, o'tmadi) natijalarini yozamiz
  const makeCompletedSession = (
    chatId: number,
    quizId: string,
    title: string,
    darsNum: number,
    userId: number,
    firstName: string,
    score: number
  ): QuizSession => ({
    sessionId: `sess_${chatId}_${quizId}_${userId}`,
    chatId,
    quiz: {
      id: quizId,
      title,
      description: title,
      trackId: "k0_ch1",
      tur: "dars",
      darsNumber: darsNum,
      passThresholdPercent: 75,
      questions: [1, 2, 3, 4].map((n) => ({
        id: `q_${n}`,
        question: `Q${n}`,
        options: ["A", "B", "C", "D"],
        correctOptionId: 0,
        timeLimitSeconds: 25,
      })),
    },
    status: "completed",
    currentQuestionIndex: 3,
    currentPollId: null,
    currentPollMessageId: null,
    questionStartTime: 0,
    timer: null,
    answeredUsers: new Set(),
    participants: new Map([
      [
        userId,
        {
          userId,
          firstName,
          score,
          totalTimeMs: 12000,
          answersCount: 4,
        },
      ],
    ]),
    consecutiveUnansweredCount: 0,
    currentQuestionAnswered: true,
    version: 1,
  });

  const sPrivD1 = makeCompletedSession(8101, "KURS_D01", "1-dars bo‘yicha test", 1, 8101, "Aziza", 4);
  const sPrivD2 = makeCompletedSession(8101, "KURS_D02", "2-dars bo‘yicha test", 2, 8101, "Aziza", 2);
  const sGrpD1 = makeCompletedSession(-1009002, "KURS_D01", "1-dars bo‘yicha test", 1, 8101, "Aziza", 4);

  await recordSessionProgressToFirestore(
    db as any,
    sPrivD1,
    Array.from(sPrivD1.participants.values()),
    nowIso
  );
  await recordSessionProgressToFirestore(
    db as any,
    sPrivD2,
    Array.from(sPrivD2.participants.values()),
    nowIso
  );
  await recordSessionProgressToFirestore(
    db as any,
    sGrpD1,
    [
      { userId: 8101, firstName: "Aziza", score: 4, totalTimeMs: 10000, answersCount: 4 },
      { userId: 8105, firstName: "Jasur", score: 3, totalTimeMs: 14000, answersCount: 4 },
    ],
    nowIso
  );

  // quiz_results kolleksiyasiga har bir ishtirokchi qatorini yozamiz (production sxemasiga aynan mos)
  await db.collection(FIRESTORE_COLLECTIONS.RESULTS).doc("row_priv_8101_d1").set({
    sessionId: sPrivD1.sessionId,
    chatId: 8101,
    scope: "private",
    trackId: "k0_ch1",
    tur: "dars",
    darsNumber: 1,
    quizId: "KURS_D01",
    quizTitle: "1-dars bo‘yicha test",
    userId: 8101,
    firstName: "Aziza",
    score: 4,
    totalQuestions: 4,
    percentage: 100,
    passed: true,
    totalTimeMs: 12000,
    createdAt: nowIso,
  });
  await db.collection(FIRESTORE_COLLECTIONS.RESULTS).doc("row_grp_8101").set({
    sessionId: "s_grp_b_1",
    chatId: -1009002,
    scope: "group",
    trackId: "k0_ch1",
    tur: "dars",
    darsNumber: 1,
    quizId: "KURS_D01",
    quizTitle: "1-dars bo‘yicha test",
    userId: 8101,
    firstName: "Aziza",
    score: 4,
    totalQuestions: 4,
    percentage: 100,
    passed: true,
    totalTimeMs: 10000,
    createdAt: nowIso,
  });
  await db.collection(FIRESTORE_COLLECTIONS.RESULTS).doc("row_grp_8105").set({
    sessionId: "s_grp_b_1",
    chatId: -1009002,
    scope: "group",
    trackId: "k0_ch1",
    tur: "dars",
    darsNumber: 1,
    quizId: "KURS_D01",
    quizTitle: "1-dars bo‘yicha test",
    userId: 8105,
    firstName: "Jasur",
    score: 3,
    totalQuestions: 4,
    percentage: 75,
    passed: true,
    totalTimeMs: 14000,
    createdAt: nowIso,
  });

  // /natijalar da 8101 uchun denominator 5 emas, aynan 2 ta ochiq modul bo'lishi shart!
  const ctxStats8101 = makeCtx({ chatId: 8101, chatType: "private", userId: 8101, api });
  await handleMyStatsCommand(ctxStats8101);
  const statsText = ctxStats8101.replies[0]?.text || "";
  assert.ok(
    statsText.includes("(2/2 · ✅ 1)"),
    `Expected (2/2 · ✅ 1) unlocked modules summary in /natijalar, got:\n${statsText}`
  );
  assert.ok(!statsText.includes("/5"));

  // ---------------------------------------------------------------------------
  // 4. Bot UX: ✅/🟡 badge, Mustaqil mashqlar (m:k:msh:...), /reyting va syncBotCommands
  // ---------------------------------------------------------------------------
  console.log("4. Shaxsiy menyuda ✅/🟡 nishonlar, Mustaqil mashqlar, /reyting va setMyCommands...");
  const ctxMenuWithBadges = makeCtx({ chatId: 8101, chatType: "private", userId: 8101, api });
  await handleMenuCommand(ctxMenuWithBadges);
  const badgeButtons = extractInlineButtons(ctxMenuWithBadges.replies[0]?.other?.reply_markup);
  assert.ok(
    badgeButtons.some((b) => b.text.includes("✅ 1-dars") && b.text.includes("(100%)")),
    `Expected ✅ 1-dars (100%) button, got: ${JSON.stringify(badgeButtons)}`
  );
  assert.ok(
    badgeButtons.some((b) => b.text.includes("🟡 2-dars") && b.text.includes("(50%)")),
    `Expected 🟡 2-dars (50%) button, got: ${JSON.stringify(badgeButtons)}`
  );

  // Dars tasdiqlash kartochkasi va Mustaqil mashqlar sahifasi
  const ctxConfirmD1 = makeCtx({
    chatId: 8101,
    chatType: "private",
    userId: 8101,
    callbackData: "m:k:d:1",
    api,
  });
  await handleMenuCallback(ctxConfirmD1);
  const confirmPayload = ctxConfirmD1.edits[0];
  assert.ok(confirmPayload.text.includes("O‘tish chegarasi: <b>75%</b>"));
  assert.ok(confirmPayload.text.includes("100%"));
  const confirmBtns = extractInlineButtons(confirmPayload.other?.reply_markup);
  const mashqBtn = confirmBtns.find((b) => String(b.callback_data).startsWith("m:k:msh:"));
  assert.ok(mashqBtn, "Mustaqil mashqlar tugmasi chiqishi shart!");
  assert.ok(Buffer.byteLength(mashqBtn!.callback_data!, "utf8") <= 64);

  const ctxMashq = makeCtx({
    chatId: 8101,
    chatType: "private",
    userId: 8101,
    callbackData: mashqBtn!.callback_data,
    api,
  });
  await handleMenuCallback(ctxMashq);
  assert.ok(ctxMashq.edits[0]?.text.includes("Mustaqil mashqlar"));
  assert.ok(ctxMashq.edits[0]?.text.includes("Fizik va kimyoviy hodisalarga"));

  // Guruh /reyting Top-10
  const ctxReytingGrp = makeCtx({
    chatId: -1009002,
    chatType: "supergroup",
    chatTitle: "Kimyo 0 dan — Yangi guruh",
    userId: 8101,
    api,
  });
  await handleGroupLeaderboardCommand(ctxReytingGrp);
  const reytingText = ctxReytingGrp.replies[0]?.text || "";
  assert.ok(reytingText.includes("🥇"));
  assert.ok(reytingText.includes("Aziza"));
  assert.ok(reytingText.includes("Jasur"));

  // syncBotCommands tekshiruvi (default, all_private_chats, all_group_chats va all_chat_administrators)
  await syncBotCommands(api as any);
  assert.equal(api.commandCalls.length, 4);

  // ---------------------------------------------------------------------------
  // 5. Admin API + Next.js BFF marshrutlari + Javob kalitlari xavfsizlik skaneri
  // ---------------------------------------------------------------------------
  console.log("5. Admin API & BFF marshrutlari va 0% javob kaliti sizib chiqish tekshiruvi...");
  const secret = "phase6_test_admin_session_secret_1234567890_secure";
  const token = createAdminSessionToken(ADMIN_GOOGLE_EMAIL, ADMIN_GOOGLE_EMAIL, secret);
  const config: EnvConfig = {
    BOT_TOKEN: "123456:ABC-DEF1234ghIkl-zyx57W2v1u123ew11",
    PORT: 0,
    NODE_ENV: "test",
    ADMIN_SESSION_SECRET: secret,
  };

  const app = express();
  app.use(express.json());
  app.use("/api", createAdminRouter(config, api));
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as any).port;
  const prevRenderUrl = process.env.RENDER_API_URL;
  process.env.RENDER_API_URL = `http://127.0.0.1:${port}`;

  try {
    // 5.1. PATCH /api/groups/:chatId/access BFF orqali 3-darsni ham ochamiz
    const accessRes = await bffGroupAccessPatch(
      makeBffReq(
        "http://localhost:3000/api/groups/-1009002/access",
        "PATCH",
        {
          cohortLabel: "Dekabr oqimi (3-darsgacha)",
          unlockedQuizIds: ["KURS_D01", "KURS_D02", "KURS_D03"],
        },
        token
      ),
      { params: Promise.resolve({ chatId: "-1009002" }) }
    );
    assert.equal(accessRes.status, 200);
    const accessJson = await accessRes.json();
    assert.equal(accessJson.ok, true);
    assert.deepEqual(accessJson.unlockedQuizIds, ["KURS_D01", "KURS_D02", "KURS_D03"]);

    // Endi 8101 shaxsiy chatda 3-darsni ham darhol ko'ra olishi shart (kesh avtomatik tozalandi!)
    const ctxAfterUnlock = makeCtx({ chatId: 8101, chatType: "private", userId: 8101, api });
    await handleMenuCommand(ctxAfterUnlock);
    const afterUnlockBtns = extractInlineButtons(ctxAfterUnlock.replies[0]?.other?.reply_markup);
    assert.ok(afterUnlockBtns.some((b) => b.text.includes("3-dars")));
    assert.ok(!afterUnlockBtns.some((b) => b.text.includes("4-dars")));

    // 5.2. GET & PATCH /api/kurs/darslar/:quizId (xavfsiz ko'rik + faol: false yashirish)
    const previewKursRes = await bffKursLessonDetailGet(
      makeBffReq("http://localhost:3000/api/kurs/darslar/KURS_D01", "GET", undefined, token),
      { params: Promise.resolve({ quizId: "KURS_D01" }) }
    );
    assert.equal(previewKursRes.status, 200);
    const previewKursJson = await previewKursRes.json();
    assert.equal(previewKursJson.savollar.length, 4);
    assert.equal(previewKursJson.mashqlar.length, 2);
    assertNoForbiddenSecretKeys(previewKursJson, "GET /api/kurs/darslar/KURS_D01");

    // 3-darsni vaqtincha yashiramiz (faol: false) va o'tish chegarasini 80% qilamiz
    const hideRes = await bffKursLessonDetailPatch(
      makeBffReq(
        "http://localhost:3000/api/kurs/darslar/KURS_D03",
        "PATCH",
        { faol: false, otishChegarasiFoiz: 80 },
        token
      ),
      { params: Promise.resolve({ quizId: "KURS_D03" }) }
    );
    assert.equal(hideRes.status, 200);
    const hideJson = await hideRes.json();
    assert.equal(hideJson.lesson.faol, false);
    assert.equal(hideJson.lesson.otishChegarasiFoiz, 80);

    // Yashirilgan 3-dars bot menyusidan yo'qoladi va startQuizById bloklaydi
    const ctxHiddenCheck = makeCtx({ chatId: 8101, chatType: "private", userId: 8101, api });
    await startQuizById(ctxHiddenCheck, "KURS_D03");
    assert.ok(ctxHiddenCheck.replies[0]?.text.includes("⏸"));

    // Ammo Admin GET /api/kurs/darslar ro'yxatida u faol: false bo'lib ko'rinib turadi
    const allDarsAdminRes = await bffKursDarslarGet(
      makeBffReq("http://localhost:3000/api/kurs/darslar?trackId=k0_ch1", "GET", undefined, token)
    );
    const allDarsAdminJson = await allDarsAdminRes.json();
    assertNoForbiddenSecretKeys(allDarsAdminJson, "GET /api/kurs/darslar");
    const d3Meta = allDarsAdminJson.darslar.find((d: any) => d.quizId === "KURS_D03");
    assert.equal(d3Meta?.faol, false);

    // Qayta yoqamiz
    await bffKursLessonDetailPatch(
      makeBffReq("http://localhost:3000/api/kurs/darslar/KURS_D03", "PATCH", { faol: true }, token),
      { params: Promise.resolve({ quizId: "KURS_D03" }) }
    );

    // 5.3. Ommaviy quizlar katalogi (/api/quizzes) va javob kalitlarisiz preview
    const pubListRes = await bffQuizzesGet(
      makeBffReq("http://localhost:3000/api/quizzes", "GET", undefined, token)
    );
    assert.equal(pubListRes.status, 200);
    const pubListJson = await pubListRes.json();
    assert.ok(pubListJson.quizzes.length >= 30);
    assertNoForbiddenSecretKeys(pubListJson, "GET /api/quizzes");

    const pubDetailRes = await bffQuizzesGet(
      makeBffReq("http://localhost:3000/api/quizzes?quizId=amino_acids", "GET", undefined, token)
    );
    assert.equal(pubDetailRes.status, 200);
    const pubDetailJson = await pubDetailRes.json();
    assert.ok(pubDetailJson.savollar.length > 10);
    assertNoForbiddenSecretKeys(pubDetailJson, "GET /api/quizzes?quizId=amino_acids");

    // 5.4. POST /api/groups/:chatId/start-quiz (mos kelmaslik tekshiruvi, e'lon va jonli poll + autoUnlock)
    const wrongModeLaunch = await bffGroupStartQuizPost(
      makeBffReq(
        "http://localhost:3000/api/groups/-1009010/start-quiz",
        "POST",
        { quizId: "KURS_D01", action: "announce" },
        token
      ),
      { params: Promise.resolve({ chatId: "-1009010" }) }
    );
    assert.equal(wrongModeLaunch.status, 400);

    // Qulflangan KURS_D04 ni autoUnlock=false bilan yuborsak 400 qaytaradi
    const lockedLaunch = await bffGroupStartQuizPost(
      makeBffReq(
        "http://localhost:3000/api/groups/-1009002/start-quiz",
        "POST",
        { quizId: "KURS_D04", action: "announce", autoUnlock: false },
        token
      ),
      { params: Promise.resolve({ chatId: "-1009002" }) }
    );
    assert.equal(lockedLaunch.status, 400);

    // autoUnlock=true bilan e'lon yuborsak 200 qaytaradi va guruhga inline tugmali kartochka ketadi!
    const msgCountBefore = api.sentMessages.length;
    const announceLaunch = await bffGroupStartQuizPost(
      makeBffReq(
        "http://localhost:3000/api/groups/-1009002/start-quiz",
        "POST",
        { quizId: "KURS_D04", action: "announce", autoUnlock: true },
        token
      ),
      { params: Promise.resolve({ chatId: "-1009002" }) }
    );
    assert.equal(announceLaunch.status, 200);
    assert.equal(api.sentMessages.length, msgCountBefore + 1);
    const lastAnnounce = api.sentMessages[api.sentMessages.length - 1];
    assert.equal(lastAnnounce.chatId, -1009002);
    assert.ok(lastAnnounce.text.includes("4-dars"));

    // Ommaviy guruhda jonli poll boshlash va /api/overview da liveSessions hamda courseCohorts ko'rinishi
    const startLiveRes = await bffGroupStartQuizPost(
      makeBffReq(
        "http://localhost:3000/api/groups/-1009010/start-quiz",
        "POST",
        { quizId: "amino_acids", action: "start" },
        token
      ),
      { params: Promise.resolve({ chatId: "-1009010" }) }
    );
    assert.equal(startLiveRes.status, 200);

    const overviewRes = await bffOverviewGet(
      makeBffReq("http://localhost:3000/api/overview", "GET", undefined, token)
    );
    assert.equal(overviewRes.status, 200);
    const overviewJson = await overviewRes.json();
    assert.ok(
      overviewJson.liveSessions.some((s: any) => s.chatId === -1009010 && s.quizId === "amino_acids")
    );
    assert.ok(
      overviewJson.courseCohorts.some((c: any) => c.chatId === -1009002 && c.unlockedCount === 4)
    );

    await quizManager.stopQuiz(-1009010, api);

    // 5.5. Cohort-filtrlangan /api/kurs/analitika, /api/kurs/passiv va /api/kurs/eksport
    const cohortAnalyticsRes = await bffAnalitikaGet(
      makeBffReq(
        "http://localhost:3000/api/kurs/analitika?trackId=k0_ch1&chatId=-1009002",
        "GET",
        undefined,
        token
      )
    );
    assert.equal(cohortAnalyticsRes.status, 200);
    const cohortAnalyticsJson = await cohortAnalyticsRes.json();
    assert.equal(cohortAnalyticsJson.ok, true);
    assert.ok(Array.isArray(cohortAnalyticsJson.courseGroups));
    assert.ok(cohortAnalyticsJson.courseGroups.some((g: any) => g.chatId === -1009002));
    // Cohort -1009002 da qatnashgan 8101, 8105 va cohortGroupId=-1009002 bo'lgan 8104 chiqadi
    const rankedIds = cohortAnalyticsJson.participantRankings.map((r: any) => r.userId);
    assert.ok(rankedIds.includes(8101));
    assert.ok(rankedIds.includes(8104));

    const cohortPassivRes = await bffPassivGet(
      makeBffReq(
        "http://localhost:3000/api/kurs/passiv?trackId=k0_ch1&chatId=-1009002",
        "GET",
        undefined,
        token
      )
    );
    assert.equal(cohortPassivRes.status, 200);
    const cohortPassivJson = await cohortPassivRes.json();
    assert.equal(cohortPassivJson.chatId, -1009002);

    const cohortCsvRes = await bffEksportGet(
      makeBffReq(
        "http://localhost:3000/api/kurs/eksport?trackId=k0_ch1&chatId=-1009002&type=summary",
        "GET",
        undefined,
        token
      )
    );
    assert.equal(cohortCsvRes.status, 200);
    assert.ok(
      String(cohortCsvRes.headers.get("content-disposition") || "").includes("g1009002")
    );
    const csvText = await cohortCsvRes.text();
    assert.ok(csvText.includes("8101"));
    assert.ok(csvText.includes("8104"));

    // 5.6. Audit regressiya tekshiruvlari:
    // (a) kimyo_8 va kimyo_9 bo'lim nomlari to'g'ri formatlanishi
    assert.equal(getQuizBolimLabel("kimyo_8"), "📘 8-sinf kimyo");
    assert.equal(getQuizBolimLabel("kimyo_9"), "📗 9-sinf kimyo");

    // (b) PATCH /api/kurs/darslar/:quizId mavzu o'zgarganda xotiradagi quiz.description ham darhol yangilanishi
    const renameRes = await bffKursLessonDetailPatch(
      makeBffReq(
        "http://localhost:3000/api/kurs/darslar/KURS_D02",
        "PATCH",
        { mavzu: "Atom tuzilishi va izotoplar" },
        token
      ),
      { params: Promise.resolve({ quizId: "KURS_D02" }) }
    );
    assert.equal(renameRes.status, 200);
    assert.ok(
      getKursItemByQuizId("KURS_D02")?.quiz?.description.includes("Atom tuzilishi va izotoplar")
    );

    // (c) Yashirin (faol: false) dars o'quvchi /natijalar maxrajini oshirmasligi
    await bffKursLessonDetailPatch(
      makeBffReq("http://localhost:3000/api/kurs/darslar/KURS_D03", "PATCH", { faol: false }, token),
      { params: Promise.resolve({ quizId: "KURS_D03" }) }
    );
    const ctxStatsHidden = makeCtx({ chatId: 8103, chatType: "private", userId: 8103, api });
    await handleMyStatsCommand(ctxStatsHidden);
    // 5 ta moduldan KURS_D03 yashirildi -> jami faol modullar 4 ta (5 ta emas!)
    assert.ok(ctxStatsHidden.replies[0]?.text.includes("/4"));
    assert.ok(!ctxStatsHidden.replies[0]?.text.includes("/5"));
    await bffKursLessonDetailPatch(
      makeBffReq("http://localhost:3000/api/kurs/darslar/KURS_D03", "PATCH", { faol: true }, token),
      { params: Promise.resolve({ quizId: "KURS_D03" }) }
    );

    // (d) Admin o'quvchi profilida (8104: cohortGroupId = -1009002) ochiq modullar soniga mos maxraj chiqishi
    const prof8104Res = await bffStudentNatijalarGet(
      makeBffReq(
        "http://localhost:3000/api/kurs/ishtirokchilar/8104/natijalar",
        "GET",
        undefined,
        token
      ),
      { params: Promise.resolve({ userId: "8104" }) }
    );
    assert.equal(prof8104Res.status, 200);
    const prof8104Json = await prof8104Res.json();
    const k0Summary = prof8104Json.trackSummaries.find((t: any) => t.trackId === "k0_ch1");
    // -1009002 guruhda D01, D02, D03 va autoUnlock orqali D04 ochilgan (4 ta, N01 yopiq!)
    assert.equal(k0Summary?.totalActiveModules, 4);

    // (e) Ko'p trackli qo'lda qo'shilgan ishtirokchida k0_ch1 uchun unlockedQuizIds berilsa, org_0 bexosdan [] ga qulflanib qolmasligi
    await uploadKursBankToFirestore({
      trackId: "org_0",
      tur: "dars",
      darslar: [
        {
          dars: 1,
          mavzu: "Organik kimyoga kirish",
          testlar: makeQuestions("org1", 4),
          mashqlar: Array.from({ length: 10 }, (_, idx) => ({
            id: `om_${idx + 1}`,
            savol: `Organik mashq #${idx + 1}: <b>uglevodorod</b> & "izomer" yozing?`,
          })),
        },
      ],
    });
    await loadKursDarslarFromFirestore();
    await addKursParticipant({
      userId: 8109,
      ism: "Ikki kursli talaba",
      tracks: ["k0_ch1", "org_0"],
      unlockedQuizIds: ["KURS_D01"],
    });
    const shell8109 = await resolveTrackShell(
      makeCtx({ chatId: 8109, chatType: "private", userId: 8109, api })
    );
    assert.equal(shell8109.shell, "kurs");
    if (shell8109.shell === "kurs") {
      assert.deepEqual(shell8109.allowedQuizIdsByTrack?.k0_ch1, ["KURS_D01"]);
      assert.equal(shell8109.allowedQuizIdsByTrack?.org_0, null);
    }

    // (f) 10 ta mashqli ORG0_D01 sahifalanishi (8 + 2) va bo'lim o'chirilganda m:k:msh: bloklanishi
    const ctxOrgMsh1 = makeCtx({
      chatId: 8109,
      chatType: "private",
      userId: 8109,
      callbackData: "m:k:msh:ORG0_D01:0:0",
      api,
    });
    await handleMenuCallback(ctxOrgMsh1);
    assert.ok(ctxOrgMsh1.edits[0]?.text.includes("(1/2)"));
    const mshNextBtn = extractInlineButtons(ctxOrgMsh1.edits[0]?.other?.reply_markup).find((b) =>
      String(b.callback_data).startsWith("m:k:msh:ORG0_D01:0:1")
    );
    assert.ok(mshNextBtn);
    assert.ok(Buffer.byteLength(mshNextBtn!.callback_data!, "utf8") <= 64);

    await updateBotSettings({ tracks: { org_0: { enabled: false } } });
    const ctxOrgMshDisabled = makeCtx({
      chatId: 8109,
      chatType: "private",
      userId: 8109,
      callbackData: "m:k:msh:ORG0_D01:0:1",
      api,
    });
    await handleMenuCallback(ctxOrgMshDisabled);
    assert.ok(ctxOrgMshDisabled.alerts.some((a: any) => String(a.text).includes("⏸")));
    await updateBotSettings({ tracks: { org_0: { enabled: true } } });

    // (g) Pass-2 Audit: kurs_progress yo'q eski o'quvchi uchun quiz_results dan zaxira badge tiklanishi
    await db.collection(FIRESTORE_COLLECTIONS.RESULTS).doc("legacy_only_8199").set({
      sessionId: "s_leg_8199",
      chatId: 8199,
      scope: "private",
      trackId: "k0_ch1",
      tur: "dars",
      darsNumber: 1,
      quizId: "KURS_D01",
      userId: 8199,
      firstName: "EskiTalaba",
      score: 4,
      totalQuestions: 4,
      percentage: 100,
      passed: true,
      totalTimeMs: 9000,
      createdAt: nowIso,
    });
    const legacyBadges = await getUserSolvedStatusMap(8199);
    assert.equal(legacyBadges.get("KURS_D01")?.bestPercentage, 100);
    assert.equal(legacyBadges.get("KURS_D01")?.passed, true);

    // (h) Pass-2 Audit: kurs guruhida /reyting faqat shu kurs bo'limi testlarini hisoblaydi (eski asosiy test aralashmaydi)
    await db.collection(FIRESTORE_COLLECTIONS.RESULTS).doc("stray_asosiy_in_kurs_grp").set({
      sessionId: "s_stray_asosiy",
      chatId: -1009002,
      scope: "group",
      trackId: "asosiy",
      quizId: "amino_acids",
      userId: 8177,
      firstName: "BegonaTest",
      score: 20,
      totalQuestions: 21,
      percentage: 95,
      totalTimeMs: 5000,
      createdAt: nowIso,
    });
    const kursOnlyLb = await getGroupAggregateLeaderboard(-1009002, 10, "k0_ch1");
    assert.ok(!kursOnlyLb.entries.some((e) => e.userId === 8177));
    assert.ok(kursOnlyLb.entries.some((e) => e.userId === 8101));

    // (i) Pass-2 Audit: bot kicked/left bo'lgan guruhda start-quiz 400 GROUP_BOT_NOT_ACTIVE qaytarishi
    await db.collection(FIRESTORE_COLLECTIONS.GROUPS).doc("-1009099").set({
      chatId: -1009099,
      title: "Chiqib ketilgan guruh",
      type: "supergroup",
      status: "kicked",
      mode: "asosiy",
      lastActivity: nowIso,
      updatedAt: nowIso,
    });
    const kickedLaunchRes = await bffGroupStartQuizPost(
      makeBffReq(
        "http://localhost:3000/api/groups/-1009099/start-quiz",
        "POST",
        { quizId: "amino_acids", action: "start" },
        token
      ),
      { params: Promise.resolve({ chatId: "-1009099" }) }
    );
    assert.equal(kickedLaunchRes.status, 400);
    const kickedLaunchJson = await kickedLaunchRes.json();
    assert.equal(kickedLaunchJson.error, "GROUP_BOT_NOT_ACTIVE");
  } finally {
    if (prevRenderUrl === undefined) {
      delete process.env.RENDER_API_URL;
    } else {
      process.env.RENDER_API_URL = prevRenderUrl;
    }
    await new Promise<void>((resolve) => server.close(() => resolve()));
    resetFirestoreState();
    clearKursDarslarForTest();
    resetBotSettingsState();
    resetShellStateForTest();
  }

  console.log("✅ BARCHA 6-BOSQICH KO'P OQIMLI VA ADMIN PANEL TESTLARI MUVAFFAQIYATLI O'TDI!");
}

runPhase6Tests().catch((err) => {
  console.error("❌ 6-bosqich testlarida xatolik:", err);
  process.exit(1);
});
