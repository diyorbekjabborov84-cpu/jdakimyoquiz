import assert from "node:assert/strict";
import http from "node:http";
import express from "express";
import { allQuizzes, getQuizById } from "../src/quiz/questions.js";
import { QuizManager, quizManager, TelegramApiSender } from "../src/quiz/quizManager.js";
import {
  FirestoreSessionStorage,
  ISessionStorage,
  SerializedSession,
} from "../src/quiz/sessionStorage.js";
import { Quiz, QuizSession } from "../src/quiz/types.js";
import {
  FIRESTORE_COLLECTIONS,
  resetFirestoreState,
  setCustomFirestoreDb,
} from "../src/firebase/firestore.js";
import { createAdminRouter } from "../src/server/adminRoutes.js";
import { createAdminSessionToken } from "../src/server/adminAuth.js";
import { EnvConfig } from "../src/config/env.js";
import {
  BroadcastInProgressError,
  getBroadcastJobStatus,
  resetBroadcastJobsForTest,
  startBackgroundBroadcast,
} from "../src/server/broadcastService.js";
import {
  clearKursDarslarForTest,
  getKursLastLoadedFromFirestoreMs,
  isKursAutoRefreshActive,
  loadKursDarslarFromFirestore,
  startKursAutoRefreshTimer,
  stopKursAutoRefreshTimer,
} from "../src/kurs/kursRepository.js";
import {
  addKursParticipant,
  resetShellStateForTest,
  setPublicPrivateAccess,
} from "../src/shell/shell.js";
import { resetBotSettingsState } from "../src/settings/botSettings.js";
import {
  buildAsosiyCategoryQuizzesPayload,
  buildAsosiyQuizConfirmPayload,
  handleMenuCallback,
  QUICK_QUIZ_COUNT,
} from "../src/bot/handlers/menu.js";
import {
  handleQuizCommand,
  handleRetryWrongCallback,
  startQuizById,
} from "../src/bot/handlers/quiz.js";
import { GET as bffLiveSessionsGet } from "../admin/app/api/live-sessions/route.js";
import { POST as bffLiveSessionStopPost } from "../admin/app/api/live-sessions/[chatId]/stop/route.js";
import { GET as bffBroadcastStatusGet } from "../admin/app/api/broadcast/status/route.js";
import { POST as bffBroadcastPost } from "../admin/app/api/broadcast/route.js";
import { GET as bffOverviewGet } from "../admin/app/api/overview/route.js";
import { GET as bffBroadcastHistoryGet } from "../admin/app/api/broadcast/history/route.js";
import { POST as bffGroupUnlockNextPost } from "../admin/app/api/groups/[chatId]/unlock-next/route.js";
import { POST as bffUserMessagePost } from "../admin/app/api/users/[userId]/message/route.js";
import { POST as bffKursNudgePost } from "../admin/app/api/kurs/nudge/route.js";
import { resetDashboardChartsCacheForTest } from "../src/server/resultsService.js";

function createFakeFirestore() {
  const collections = new Map<string, Map<string, any>>();
  const writeLog: Array<{ col: string; id: string; data: any; opts?: any }> = [];
  let lessonReadCount = 0;

  const getCol = (name: string) => {
    if (!collections.has(name)) collections.set(name, new Map());
    return collections.get(name)!;
  };

  const db: any = {
    writeLog,
    getLessonReadCount: () => lessonReadCount,
    rows: (name: string) => getCol(name),
    batch: () => {
      const ops: Array<() => void> = [];
      return {
        set: (ref: any, data: any, opts?: any) => {
          ops.push(() => ref.setSync(data, opts));
        },
        commit: async () => {
          for (const op of ops) op();
        },
      };
    },
    collection: (name: string) => ({
      get: async () => {
        if (name === FIRESTORE_COLLECTIONS.KURS_LESSONS) {
          lessonReadCount += 1;
          await new Promise((r) => setTimeout(r, 20));
        }
        const docs = [...getCol(name).entries()].map(([id, d]) => ({
          id,
          data: () => ({ ...d }),
        }));
        return { docs, empty: docs.length === 0, size: docs.length };
      },
      where: (field: string, op: string, val: any) => {
        const filtered = () =>
          [...getCol(name).entries()].filter(([, d]) => (op === "==" ? d[field] === val : true));
        const makeQ = () => ({
          limit: () => makeQ(),
          orderBy: () => makeQ(),
          count: () => ({
            get: async () => ({ data: () => ({ count: filtered().length }) }),
          }),
          get: async () => {
            const docs = filtered().map(([id, d]) => ({ id, data: () => ({ ...d }) }));
            return { docs, empty: docs.length === 0 };
          },
        });
        return makeQ();
      },
      limit: () => ({
        get: async () => {
          const docs = [...getCol(name).entries()].map(([id, d]) => ({
            id,
            data: () => ({ ...d }),
          }));
          return { docs, empty: docs.length === 0, size: docs.length };
        },
      }),
      orderBy: () => ({
        limit: () => ({
          get: async () => {
            const docs = [...getCol(name).entries()].map(([id, d]) => ({
              id,
              data: () => ({ ...d }),
            }));
            return { docs, empty: docs.length === 0 };
          },
        }),
      }),
      count: () => ({
        get: async () => ({ data: () => ({ count: getCol(name).size }) }),
      }),
      doc: (id: string) => ({
        id,
        get: async () => ({
          id,
          exists: getCol(name).has(id),
          data: () => (getCol(name).has(id) ? { ...getCol(name).get(id) } : undefined),
        }),
        setSync: (data: any, opts?: any) => {
          writeLog.push({ col: name, id, data: { ...data }, opts });
          const prev = opts?.merge ? getCol(name).get(id) || {} : {};
          getCol(name).set(id, { ...prev, ...data });
        },
        set: async (data: any, opts?: any) => {
          writeLog.push({ col: name, id, data: { ...data }, opts });
          const prev = opts?.merge ? getCol(name).get(id) || {} : {};
          getCol(name).set(id, { ...prev, ...data });
        },
        delete: async () => {
          getCol(name).delete(id);
        },
      }),
      add: async (data: any) => {
        const id = `doc_${getCol(name).size + 1}`;
        getCol(name).set(id, { ...data });
        return { id };
      },
    }),
    runTransaction: async (fn: any) =>
      fn({
        get: (ref: any) => ref.get(),
        set: (ref: any, data: any, opts?: any) => ref.set(data, opts),
      }),
  };

  return db;
}

class MemoryStorage implements ISessionStorage {
  public map = new Map<number, SerializedSession>();
  public failDelete = false;
  async saveSession(session: QuizSession): Promise<void> {
    this.map.set(session.chatId, {
      sessionId: session.sessionId,
      chatId: session.chatId,
      quiz: session.quiz,
      status: session.status as "running" | "paused" | "finishing",
      currentQuestionIndex: session.currentQuestionIndex,
      consecutiveUnansweredCount: session.consecutiveUnansweredCount,
      participants: Array.from(session.participants.entries()),
      answeredUsers: Array.from(session.answeredUsers),
      savedAt: session.pausedAt ?? Date.now(),
      version: session.version,
      finalMessageSent: Boolean(session.finalMessageSent),
      sentChunksCount: session.sentChunksCount || 0,
    });
  }
  async deleteSession(chatId: number): Promise<void> {
    if (this.failDelete) throw new Error("Simulated delete failure");
    this.map.delete(chatId);
  }
  async loadAllSessions(): Promise<SerializedSession[]> {
    return Array.from(this.map.values());
  }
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

function makeMockCtx(opts: {
  chatId: number;
  chatType: "private" | "supergroup";
  userId: number;
  text?: string;
  callbackData?: string;
}) {
  const replies: Array<{ text: string; options?: any }> = [];
  const edits: Array<{ text: string; options?: any }> = [];
  const alerts: Array<any> = [];
  const sentMessages: Array<{ chatId: number | string; text: string; other?: any }> = [];
  const sentPolls: Array<{ chatId: number | string; question: string; options: string[] }> = [];
  let pollCounter = 1;

  const api: TelegramApiSender = {
    sendPoll: async (chatId, question, options) => {
      sentPolls.push({ chatId, question, options });
      return { message_id: pollCounter, poll: { id: `p_ctx_${pollCounter++}` } };
    },
    stopPoll: async () => ({}),
    sendMessage: async (chatId, text, other) => {
      sentMessages.push({ chatId, text, other });
      return { message_id: 100 + sentMessages.length };
    },
  };

  const ctx: any = {
    chat: { id: opts.chatId, type: opts.chatType, title: "Test Chat" },
    from: { id: opts.userId, first_name: "TestUser", username: "testuser" },
    message: opts.text ? { text: opts.text, message_id: 10 } : undefined,
    callbackQuery: opts.callbackData
      ? { id: "cb_1", data: opts.callbackData, message: { message_id: 20, text: "menu" } }
      : undefined,
    api,
    reply: async (text: string, options?: any) => {
      replies.push({ text, options });
      return { message_id: 200 + replies.length };
    },
    editMessageText: async (text: string, options?: any) => {
      edits.push({ text, options });
      return true;
    },
    answerCallbackQuery: async (payload?: any) => {
      alerts.push(payload || {});
      return true;
    },
  };

  return { ctx, api, replies, edits, alerts, sentMessages, sentPolls };
}

async function runPhase7Tests() {
  console.log("==================================================================");
  console.log("🚀 PHASE 7 (A1-A5 + B1-B5) UPGRADE & AUDIT TEST SUITE");
  console.log("==================================================================");

  // A1: FirestoreSessionStorage omits quizData on subsequent writes of same sessionId + answeredUsers cleared per question
  console.log("\n1. [A1] FirestoreSessionStorage quizData diff write & answeredUsers cleanup...");
  const db = createFakeFirestore();
  setCustomFirestoreDb(db);
  const fsStorage = new FirestoreSessionStorage(db);
  const sampleQuiz: Quiz = {
    id: "P7_Q1",
    title: "Phase 7 Test",
    description: "Test",
    questions: [
      { id: "p7_1", question: "Q1?", options: ["A", "B", "C", "D"], correctOptionId: 0, timeLimitSeconds: 20 },
      { id: "p7_2", question: "Q2?", options: ["A", "B", "C", "D"], correctOptionId: 1, timeLimitSeconds: 20 },
      { id: "p7_3", question: "Q3?", options: ["A", "B", "C", "D"], correctOptionId: 2, timeLimitSeconds: 20 },
    ],
  };

  const fsManager = new QuizManager(fsStorage);
  let pSeq = 1;
  const mockApi: TelegramApiSender & { messages: any[]; polls: any[] } = {
    messages: [],
    polls: [],
    sendPoll: async (chatId, question, options, other) => {
      const id = `poll_a1_${pSeq++}`;
      mockApi.polls.push({ chatId, id, question, options, other });
      return { message_id: pSeq, poll: { id } };
    },
    stopPoll: async () => ({}),
    sendMessage: async (chatId, text, other) => {
      mockApi.messages.push({ chatId, text, other });
      return { message_id: 900 + mockApi.messages.length };
    },
  };

  await fsManager.startQuiz(-1007701, sampleQuiz, mockApi);
  // First write MUST include quizData
  const firstSessionWrite = db.writeLog.find(
    (w: any) => w.col === FIRESTORE_COLLECTIONS.SESSIONS && w.id === "-1007701"
  );
  assert.ok(firstSessionWrite?.data?.quizData, "1-yozuvda quizData bo'lishi shart");

  // Send Q1, answer it, then send Q2
  await fsManager.sendNextQuestion(-1007701, mockApi);
  const q1PollId = mockApi.polls[0].id;
  await fsManager.handlePollAnswer({
    pollId: q1PollId,
    user: { id: 501, first_name: "Ali" },
    optionIds: [0],
  });
  assert.equal(fsManager.getSession(-1007701)!.answeredUsers.size, 1);

  // Subsequent write for same sessionId MUST omit quizData and use { merge: true }
  const sessionWrites = db.writeLog.filter(
    (w: any) => w.col === FIRESTORE_COLLECTIONS.SESSIONS && w.id === "-1007701"
  );
  assert.ok(sessionWrites.length >= 2);
  const laterWrite = sessionWrites[sessionWrites.length - 1];
  assert.equal("quizData" in laterWrite.data, false, "Keyingi yozuvlarda quizData qayta yozilmasligi kerak");
  assert.equal(laterWrite.opts?.merge, true, "Keyingi yozuvlar merge:true bilan yozilishi kerak");

  // Moving to Q2 clears old poll's answeredUsers
  await fsManager.sendNextQuestion(-1007701, mockApi);
  assert.equal(
    fsManager.getSession(-1007701)!.answeredUsers.size,
    0,
    "Keyingi savol yuborilganda eski poll answeredUsers tozalanishi kerak"
  );
  await fsManager.stopQuiz(-1007701, mockApi);
  console.log("  ✅ A1 tasdiqlandi");

  // A3: stopQuiz conditional queue text & pausedAt on deleteSession error
  console.log("\n2. [A3] stopQuiz navbat xabari va xatolikda pausedAt...");
  const memStorage = new MemoryStorage();
  const a3Manager = new QuizManager(memStorage);
  mockApi.messages = [];
  await a3Manager.startQuiz(-1007702, sampleQuiz, mockApi);
  await a3Manager.stopQuiz(-1007702, mockApi);
  assert.equal(
    mockApi.messages[mockApi.messages.length - 1].text,
    "🛑 <b>Test to‘xtatildi.</b>",
    "Navbat bo'sh bo'lsa 'Navbat tozalandi' chiqmasligi kerak"
  );

  // With queued quiz:
  const q2: Quiz = { ...sampleQuiz, id: "P7_Q2", title: "Queued Quiz" };
  mockApi.messages = [];
  await a3Manager.startQuiz(-1007703, sampleQuiz, mockApi);
  const qRes = await a3Manager.startQuiz(-1007703, q2, mockApi, true);
  assert.equal(qRes.queued, true);
  await a3Manager.stopQuiz(-1007703, mockApi);
  assert.equal(
    mockApi.messages[mockApi.messages.length - 1].text,
    "🛑 <b>Test to‘xtatildi. Navbat tozalandi.</b>",
    "Navbatda test bo'lsa 'Navbat tozalandi' ko'rsatilishi kerak"
  );

  // Error fallback sets pausedAt:
  await a3Manager.startQuiz(-1007704, sampleQuiz, mockApi);
  memStorage.failDelete = true;
  await assert.rejects(() => a3Manager.stopQuiz(-1007704, mockApi), /Simulated delete failure/);
  const failedSess = a3Manager.getSession(-1007704)!;
  assert.equal(failedSess.status, "paused");
  assert.ok(typeof failedSess.pausedAt === "number" && failedSess.pausedAt > 0, "pausedAt o'rnatilishi shart");
  memStorage.failDelete = false;
  await a3Manager.stopQuiz(-1007704, mockApi);
  console.log("  ✅ A3 tasdiqlandi");

  // A4: okQuestions.ts has zero raw underscore chemistry tokens & passes Telegram limits
  console.log("\n3. [A4] OK1-OK6 Unicode kimyo yozuvi va Telegram limitlari...");
  const rawUnderscorePattern = /\b(?:S_N1|S_N2|S_EAr|S_NAr|S_Ni|S_N|S_R|A_E|A_R|E_stab|t_suy|T_suyuq|C_β–H|C_α–Br|C_ar–Cl|C_ar–X)\b/;
  let foundUnicodeSn2 = 0;
  const okQuizzes = allQuizzes.filter((q) => /^OK[1-6]$/.test(q.id));
  assert.equal(okQuizzes.length, 6);
  for (const quiz of okQuizzes) {
    assert.equal(quiz.questions.length, 50);
    for (const q of quiz.questions) {
      const texts = [q.question, ...q.options, q.explanation || ""];
      for (const t of texts) {
        assert.equal(rawUnderscorePattern.test(t), false, `Raw underscore qoldi: ${quiz.id}/${q.id}: ${t}`);
        if (t.includes("Sₙ2")) foundUnicodeSn2++;
      }
      assert.ok((`[50/50] ${q.question}`).length <= 300, `${q.id} savol > 300`);
      q.options.forEach((opt) => assert.ok(opt.length <= 100, `${q.id} variant > 100`));
      if (q.explanation) assert.ok(q.explanation.length <= 200, `${q.id} izoh > 200`);
    }
  }
  assert.ok(foundUnicodeSn2 >= 30, "Sₙ2 Unicode belgilari mavjud bo'lishi kerak");
  console.log(`  ✅ A4 tasdiqlandi (0 raw underscore, ${foundUnicodeSn2} ta toza Sₙ2)`);

  // B1: Private mistake-retry mini-quiz (tracks wrong answers, shows button, launches retry, doesn't corrupt kurs_progress)
  console.log("\n4. [B1] Shaxsiy chatda xatolarni qayta yechish (retry_wrong)...");
  resetShellStateForTest();
  resetBotSettingsState();
  clearKursDarslarForTest();
  const privateUserId = 990001;
  await setPublicPrivateAccess(privateUserId, { enabled: true, durationDays: 30, grantedBy: "admin" });

  // Use global quizManager so handleRetryWrongCallback finds the stored token
  const b1Quiz: Quiz = {
    id: "OK1",
    title: "B1 Sample",
    description: "B1",
    shuffle: false,
    questions: [
      { id: "b1_q1", question: "1?", options: ["A", "B", "C", "D"], correctOptionId: 0, timeLimitSeconds: 20 },
      { id: "b1_q2", question: "2?", options: ["A", "B", "C", "D"], correctOptionId: 1, timeLimitSeconds: 20 },
      { id: "b1_q3", question: "3?", options: ["A", "B", "C", "D"], correctOptionId: 2, timeLimitSeconds: 20 },
    ],
  };
  mockApi.messages = [];
  mockApi.polls = [];
  await quizManager.startQuiz(privateUserId, b1Quiz, mockApi);
  // Q1: correct (0)
  await quizManager.sendNextQuestion(privateUserId, mockApi);
  await quizManager.handlePollAnswer({
    pollId: mockApi.polls[0].id,
    user: { id: privateUserId, first_name: "Student" },
    optionIds: [0],
  });
  // Q2: wrong (0 instead of 1)
  await quizManager.sendNextQuestion(privateUserId, mockApi);
  await quizManager.handlePollAnswer({
    pollId: mockApi.polls[1].id,
    user: { id: privateUserId, first_name: "Student" },
    optionIds: [0],
  });
  // Q3: wrong (0 instead of 2)
  await quizManager.sendNextQuestion(privateUserId, mockApi);
  await quizManager.handlePollAnswer({
    pollId: mockApi.polls[2].id,
    user: { id: privateUserId, first_name: "Student" },
    optionIds: [0],
  });
  await quizManager.finishQuiz(privateUserId, mockApi);

  const finalMsg = mockApi.messages[mockApi.messages.length - 1];
  const finalBtns = finalMsg.other.reply_markup.inline_keyboard.flat();
  const retryBtn = finalBtns.find((b: any) => String(b.callback_data || "").startsWith("retry_wrong_"));
  assert.ok(retryBtn, "Yakuniy xabarda '🔁 Xatolarimni qayta yechish' tugmasi bo'lishi shart");
  assert.ok(retryBtn.text.includes("2 ta"), "2 ta xato savol soni ko'rsatilishi kerak");
  assert.ok(Buffer.byteLength(retryBtn.callback_data, "utf8") <= 64, "callback_data <= 64 bayt");

  // Another user cannot hijack the retry token
  const intruderId = 990002;
  await setPublicPrivateAccess(intruderId, { enabled: true, durationDays: 30, grantedBy: "admin" });
  const intruderCtx = makeMockCtx({
    chatId: intruderId,
    chatType: "private",
    userId: intruderId,
    callbackData: retryBtn.callback_data,
  });
  await handleRetryWrongCallback(intruderCtx.ctx);
  assert.equal(quizManager.isQuizActive(intruderId), false, "Begona foydalanuvchi tokenni ishlata olmasligi kerak");

  // Owner launches mistake-retry mini-quiz (only 2 missed questions, marked isMistakeRetry=true)
  const ownerCtx = makeMockCtx({
    chatId: privateUserId,
    chatType: "private",
    userId: privateUserId,
    callbackData: retryBtn.callback_data,
  });
  await handleRetryWrongCallback(ownerCtx.ctx);
  const retrySession = quizManager.getSession(privateUserId);
  assert.ok(retrySession, "Xatolar mini-testi boshlanishi kerak");
  assert.equal(retrySession.quiz.questions.length, 2);
  assert.equal(retrySession.quiz.isMistakeRetry, true);
  assert.ok(retrySession.quiz.title.includes("Xatolar ustida ishlash"));
  await quizManager.stopQuiz(privateUserId, ownerCtx.api);

  // Verify isMistakeRetry does NOT write to kurs_progress even for a kurs quizId
  const progressDb = createFakeFirestore();
  const progressStorage = new FirestoreSessionStorage(progressDb);
  const progressQm = new QuizManager(progressStorage);
  const retryKursQuiz: Quiz = {
    id: "KURS_D01",
    title: "1-dars (Xatolar ustida ishlash)",
    description: "Retry",
    trackId: "k0_ch1",
    tur: "dars",
    darsNumber: 1,
    isMistakeRetry: true,
    questions: [
      { id: "rk_1", question: "Q?", options: ["A", "B", "C", "D"], correctOptionId: 0, timeLimitSeconds: 20 },
    ],
  };
  await progressQm.startQuiz(privateUserId, retryKursQuiz, mockApi);
  await progressQm.sendNextQuestion(privateUserId, mockApi);
  const lastPollId = mockApi.polls[mockApi.polls.length - 1].id;
  await progressQm.handlePollAnswer({
    pollId: lastPollId,
    user: { id: privateUserId, first_name: "Student" },
    optionIds: [0],
  });
  await progressQm.finishQuiz(privateUserId, mockApi);
  assert.equal(
    progressDb.rows(FIRESTORE_COLLECTIONS.KURS_PROGRESS).size,
    0,
    "isMistakeRetry mini-testi rasmiy kurs_progress ni o'zgartirmasligi kerak"
  );
  console.log("  ✅ B1 tasdiqlandi");

  // B3: 20-question quick mode vs 50-question full mode for large public quizzes (>= 30)
  console.log("\n5. [B3] Katta testlar (>= 30 savol) uchun 20 talik tezkor vs to'liq rejim...");
  setCustomFirestoreDb(db);
  const ok1 = getQuizById("OK1")!;
  assert.equal(ok1.questions.length, 50);

  const catPayload = buildAsosiyCategoryQuizzesPayload("organik", 0);
  const ok1Btn = catPayload.reply_markup.inline_keyboard
    .flat()
    .find((b) => b.callback_data.includes("OK1"));
  assert.ok(ok1Btn, "Organik bo'limida OK1 tugmasi bo'lishi kerak");
  assert.equal(ok1Btn.callback_data, "m:a:itm:OK1:0", "50 talik test rejim tanlash kartasini ochishi kerak");

  const confirmPayload = buildAsosiyQuizConfirmPayload(ok1, { backBolim: "organik", backPage: 0 });
  const confirmBtns = confirmPayload.reply_markup.inline_keyboard.flat();
  assert.ok(confirmBtns.some((b) => b.callback_data === `m:a:go:OK1:${QUICK_QUIZ_COUNT}`));
  assert.ok(confirmBtns.some((b) => b.callback_data === "m:a:go:OK1:all"));
  confirmBtns.forEach((b) => assert.ok(Buffer.byteLength(b.callback_data, "utf8") <= 64));

  // Click quick mode via handleMenuCallback -> starts 20-question quiz without mutating OK1
  const quickCb = makeMockCtx({
    chatId: privateUserId,
    chatType: "private",
    userId: privateUserId,
    callbackData: "m:a:go:OK1:20",
  });
  await handleMenuCallback(quickCb.ctx);
  const quickSess = quizManager.getSession(privateUserId);
  assert.ok(quickSess, "Tezkor 20 talik test boshlanishi kerak");
  assert.equal(quickSess.quiz.questions.length, 20);
  assert.ok(quickSess.quiz.title.includes("Tezkor 20 ta"));
  assert.equal(getQuizById("OK1")!.questions.length, 50, "Asl OK1 massivi o'zgarmasligi kerak");
  await quizManager.stopQuiz(privateUserId, quickCb.api);

  // /quiz OK1 20 command also works; /quiz OK1 launches full 50
  const cmdQuick = makeMockCtx({
    chatId: privateUserId,
    chatType: "private",
    userId: privateUserId,
    text: "/quiz OK1 20",
  });
  await handleQuizCommand(cmdQuick.ctx);
  assert.equal(quizManager.getSession(privateUserId)?.quiz.questions.length, 20);
  await quizManager.stopQuiz(privateUserId, cmdQuick.api);

  const cmdFull = makeMockCtx({
    chatId: privateUserId,
    chatType: "private",
    userId: privateUserId,
    text: "/quiz OK1",
  });
  await handleQuizCommand(cmdFull.ctx);
  assert.equal(quizManager.getSession(privateUserId)?.quiz.questions.length, 50);
  await quizManager.stopQuiz(privateUserId, cmdFull.api);
  console.log("  ✅ B3 tasdiqlandi");

  // B2 + B4 + A2: Live sessions monitor/stop, Async Broadcast with polling, & migrated BFF routes
  console.log("\n6. [B2 + B4 + A2] Jonli testlar monitori, Async Broadcast va BFF proxy...");
  resetBroadcastJobsForTest();
  await db.collection(FIRESTORE_COLLECTIONS.GROUPS).doc("-1009911").set({
    chatId: -1009911,
    title: "Kimyo 0 dan — 8 dekabr",
    mode: "kurs",
    status: "active",
  });

  const adminConfig: EnvConfig = {
    BOT_TOKEN: "test-token",
    NODE_ENV: "test",
    PORT: 0,
    ADMIN_TELEGRAM_ID: "123456",
    ADMIN_SESSION_SECRET: "super-secret-phase7-test-key-minimum-32-chars",
  };
  const sentBroadcasts: any[] = [];
  const fakeTgApi: any = {
    sendMessage: async (chatId: number, text: string) => {
      sentBroadcasts.push({ chatId, text });
      await new Promise((r) => setTimeout(r, 15));
      return { message_id: 1 };
    },
    stopPoll: async () => ({}),
  };

  const app = express();
  app.use(express.json());
  app.use("/api", createAdminRouter(adminConfig, fakeTgApi));
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as any).port;
  const prevRenderUrl = process.env.RENDER_API_URL;
  process.env.RENDER_API_URL = `http://127.0.0.1:${port}`;
  const adminToken = createAdminSessionToken(
    "123456",
    "diyorbek",
    adminConfig.ADMIN_SESSION_SECRET!
  );

  try {
    // Start a live session on global quizManager
    await quizManager.startQuiz(-1009911, sampleQuiz, mockApi);

    // BFF GET /api/live-sessions
    const liveRes = await bffLiveSessionsGet(
      makeBffReq("http://localhost:3000/api/live-sessions", "GET", undefined, adminToken)
    );
    assert.equal(liveRes.status, 200);
    const liveJson = await liveRes.json();
    assert.equal(liveJson.ok, true);
    const foundLive = liveJson.sessions.find((s: any) => s.chatId === -1009911);
    assert.ok(foundLive, "Jonli sessiya ro'yxatda ko'rinishi kerak");
    assert.equal(foundLive.chatTitle, "Kimyo 0 dan — 8 dekabr");

    // BFF POST /api/live-sessions/:chatId/stop
    const stopRes = await bffLiveSessionStopPost(
      makeBffReq(
        "http://localhost:3000/api/live-sessions/-1009911/stop",
        "POST",
        { sessionId: foundLive.sessionId },
        adminToken
      ),
      { params: Promise.resolve({ chatId: "-1009911" }) }
    );
    assert.equal(stopRes.status, 200);
    assert.equal(quizManager.isQuizActive(-1009911), false, "Admin masofadan testni to'xtatishi kerak");

    // B4: Async broadcast via BFF returns 202 and completes in background
    const bcRes = await bffBroadcastPost(
      makeBffReq(
        "http://localhost:3000/api/broadcast",
        "POST",
        {
          target: "selected_groups",
          selectedChatIds: [-1009911, -1009912],
          message: "<b>Phase 7 Async Test</b>",
          async: true,
        },
        adminToken
      )
    );
    assert.equal(bcRes.status, 202, "Async broadcast 202 Accepted qaytarishi kerak");
    const bcJson = await bcRes.json();
    assert.equal(bcJson.ok, true);
    assert.equal(bcJson.async, true);
    assert.equal(bcJson.job.totalTargets, 2);

    // Wait for background job to finish by polling BFF /api/broadcast/status
    let finalJob: any = bcJson.job;
    for (let i = 0; i < 40 && finalJob.status === "running"; i++) {
      await new Promise((r) => setTimeout(r, 40));
      const stRes = await bffBroadcastStatusGet(
        makeBffReq(
          `http://localhost:3000/api/broadcast/status?jobId=${encodeURIComponent(bcJson.job.id)}`,
          "GET",
          undefined,
          adminToken
        )
      );
      assert.equal(stRes.status, 200);
      const stJson = await stRes.json();
      finalJob = stJson.job;
    }
    assert.equal(finalJob.status, "completed");
    assert.equal(finalJob.successful, 2);
    assert.equal(finalJob.failed, 0);

    // Concurrent lock on startBackgroundBroadcast throws BroadcastInProgressError
    const slowApi = {
      sendMessage: async () => {
        await new Promise((r) => setTimeout(r, 120));
      },
    };
    const runningJob = await startBackgroundBroadcast(
      { target: "selected_groups", selectedChatIds: [-1009921], message: "Lock test" },
      slowApi
    );
    await assert.rejects(
      () =>
        startBackgroundBroadcast(
          { target: "selected_groups", selectedChatIds: [-1009922], message: "Parallel" },
          slowApi
        ),
      BroadcastInProgressError
    );
    // Wait until runningJob finishes cleanly
    for (let i = 0; i < 40 && getBroadcastJobStatus(runningJob.id)?.status === "running"; i++) {
      await new Promise((r) => setTimeout(r, 30));
    }

    // A2 + Dashboard Charts: Migrated BFF routes (overview & broadcast/history) work via proxyRenderJson
    resetDashboardChartsCacheForTest();
    const ovRes = await bffOverviewGet(
      makeBffReq("http://localhost:3000/api/overview", "GET", undefined, adminToken)
    );
    assert.equal(ovRes.status, 200);
    const ovJson = await ovRes.json();
    assert.ok(ovJson.charts, "Overview javobida charts obyekti bo'lishi kerak");
    assert.equal(ovJson.charts.activity14d.length, 14, "14 kunlik faollik grafigi 14 ta kundan iborat bo'lishi kerak");
    assert.equal(ovJson.charts.trackStats.length, 3, "3 ta kurs yo'nalishi statistikasi bo'lishi kerak");

    const histRes = await bffBroadcastHistoryGet(
      makeBffReq("http://localhost:3000/api/broadcast/history", "GET", undefined, adminToken)
    );
    assert.equal(histRes.status, 200);
    const histJson = await histRes.json();
    assert.ok(histJson.history.length >= 1);

    // Top Admin Features: +1 unlock-next, Direct Message (DM), Smart Nudge
    await db.collection(FIRESTORE_COLLECTIONS.KURS_LESSONS).doc("dars_01").set({
      dars: 1,
      trackId: "k0_ch1",
      tur: "dars",
      mavzu: "1-dars",
      faol: true,
      testlar: [{ id: "u1", savol: "S1?", variantlar: { A: "1", B: "2", C: "3", D: "4" }, javob: "A" }],
    });
    await db.collection(FIRESTORE_COLLECTIONS.KURS_LESSONS).doc("dars_02").set({
      dars: 2,
      trackId: "k0_ch1",
      tur: "dars",
      mavzu: "2-dars",
      faol: true,
      testlar: [{ id: "u2", savol: "S2?", variantlar: { A: "1", B: "2", C: "3", D: "4" }, javob: "B" }],
    });
    await loadKursDarslarFromFirestore();
    await db.collection(FIRESTORE_COLLECTIONS.GROUPS).doc("-1009911").set(
      {
        chatId: -1009911,
        title: "Kimyo 0 dan — 8 dekabr",
        mode: "kurs",
        status: "active",
        unlockedQuizIds: ["KURS_D01"],
      },
      { merge: true }
    );
    resetShellStateForTest();

    const unlockRes = await bffGroupUnlockNextPost(
      makeBffReq("http://localhost:3000/api/groups/-1009911/unlock-next", "POST", undefined, adminToken),
      { params: Promise.resolve({ chatId: "-1009911" }) }
    );
    assert.equal(unlockRes.status, 200);
    const unlockJson = await unlockRes.json();
    assert.equal(unlockJson.ok, true);
    assert.equal(unlockJson.unlockedQuizId, "KURS_D02");
    assert.equal(unlockJson.unlockedCount, 2);

    const dmBefore = sentBroadcasts.length;
    const dmRes = await bffUserMessagePost(
      makeBffReq(
        "http://localhost:3000/api/users/777111/message",
        "POST",
        { message: "<b>Salom!</b> Darsingizni unutmang." },
        adminToken
      ),
      { params: Promise.resolve({ userId: "777111" }) }
    );
    assert.equal(dmRes.status, 200);
    assert.equal(sentBroadcasts.length, dmBefore + 1);
    assert.equal(sentBroadcasts[sentBroadcasts.length - 1].chatId, 777111);

    const nudgeBefore = sentBroadcasts.length;
    const nudgeRes = await bffKursNudgePost(
      makeBffReq(
        "http://localhost:3000/api/kurs/nudge",
        "POST",
        { userIds: [777112, 777113], message: "Eslatma!" },
        adminToken
      )
    );
    assert.equal(nudgeRes.status, 200);
    const nudgeJson = await nudgeRes.json();
    assert.equal(nudgeJson.successful, 2);
    assert.equal(sentBroadcasts.length, nudgeBefore + 2);
  } finally {
    if (prevRenderUrl === undefined) delete process.env.RENDER_API_URL;
    else process.env.RENDER_API_URL = prevRenderUrl;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  console.log("  ✅ B2, B4 va A2 tasdiqlandi");

  // B5: kurs_darslar single-flight dedup & auto-refresh timer lifecycle
  console.log("\n7. [B5] kurs_darslar single-flight dedup va avto-yangilash taymeri...");
  clearKursDarslarForTest();
  db.rows(FIRESTORE_COLLECTIONS.KURS_LESSONS).clear();
  await db.collection(FIRESTORE_COLLECTIONS.KURS_LESSONS).doc("dars_01").set({
    dars: 1,
    trackId: "k0_ch1",
    tur: "dars",
    mavzu: "Auto Refresh Dars 1",
    faol: true,
    testlar: [
      {
        id: "ar_1",
        savol: "Suv formulasi?",
        variantlar: { A: "H₂O", B: "CO₂", C: "NaCl", D: "O₂" },
        javob: "A",
      },
    ],
  });
  const readsBefore = db.getLessonReadCount();
  const [r1, r2, r3] = await Promise.all([
    loadKursDarslarFromFirestore(),
    loadKursDarslarFromFirestore(),
    loadKursDarslarFromFirestore(),
  ]);
  assert.equal(r1.lessonsCount, 1);
  assert.equal(r2.lessonsCount, 1);
  assert.equal(r3.lessonsCount, 1);
  assert.equal(
    db.getLessonReadCount() - readsBefore,
    1,
    "Parallel loadKursDarslarFromFirestore chaqiruvlari bitta Firestore o'qishga birlashishi kerak"
  );
  assert.ok(getKursLastLoadedFromFirestoreMs() > 0);

  startKursAutoRefreshTimer(60_000);
  assert.equal(isKursAutoRefreshActive(), true);
  stopKursAutoRefreshTimer();
  assert.equal(isKursAutoRefreshActive(), false);
  clearKursDarslarForTest();
  resetFirestoreState();
  console.log("  ✅ B5 tasdiqlandi");

  console.log("\n🎉 BARCHA PHASE 7 TESTLARI MUVAFFAQIYATLI O'TDI!");
}

runPhase7Tests().catch((err) => {
  console.error("❌ Phase 7 test xatosi:", err);
  process.exit(1);
});
