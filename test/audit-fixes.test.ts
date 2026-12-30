import assert from "node:assert/strict";
import http from "node:http";
import express from "express";
import { allQuizzes } from "../src/quiz/questions.js";
import {
  clampTelegramText,
  QuizManager,
  TelegramApiSender,
} from "../src/quiz/quizManager.js";
import { ISessionStorage, SerializedSession } from "../src/quiz/sessionStorage.js";
import { Quiz, QuizSession } from "../src/quiz/types.js";
import {
  setCustomFirestoreDb,
  resetFirestoreState,
  FIRESTORE_COLLECTIONS,
} from "../src/firebase/firestore.js";
import {
  trackGroupEvent,
  trackUserEvent,
  resetTrackerThrottleForTest,
} from "../src/tracking/tracker.js";
import {
  executeBroadcast,
  BroadcastInProgressError,
} from "../src/server/broadcastService.js";
import { handleInlineQuery } from "../src/bot/handlers/inlineQuery.js";
import { handleMyStatsCommand } from "../src/bot/handlers/stats.js";
import {
  resetShellStateForTest,
  setPublicPrivateAccess,
} from "../src/shell/shell.js";
import { resetBotSettingsState } from "../src/settings/botSettings.js";
import { createAdminRouter } from "../src/server/adminRoutes.js";
import { EnvConfig } from "../src/config/env.js";

function createCountingFirestore() {
  const collections = new Map<string, Map<string, any>>();
  let txCount = 0;
  const getCol = (name: string) => {
    if (!collections.has(name)) collections.set(name, new Map());
    return collections.get(name)!;
  };
  const db: any = {
    getTxCount: () => txCount,
    rows: (name: string) => getCol(name),
    collection: (name: string) => ({
      where: (field: string, op: string, val: any) => {
        const makeQ = () => ({
          limit: () => makeQ(),
          orderBy: () => makeQ(),
          get: async () => {
            const docs = [...getCol(name).entries()]
              .filter(([, d]) => (op === "==" ? d[field] === val : true))
              .map(([id, d]) => ({ id, data: () => ({ ...d }) }));
            return { docs, empty: docs.length === 0 };
          },
        });
        return makeQ();
      },
      doc: (id: string) => ({
        id,
        get: async () => ({
          id,
          exists: getCol(name).has(id),
          data: () => (getCol(name).has(id) ? { ...getCol(name).get(id) } : undefined),
        }),
        set: async (data: any, opts?: any) => {
          const prev = opts?.merge ? getCol(name).get(id) || {} : {};
          getCol(name).set(id, { ...prev, ...data });
        },
      }),
      add: async (data: any) => {
        const id = `doc_${getCol(name).size + 1}`;
        getCol(name).set(id, { ...data });
        return { id };
      },
    }),
    runTransaction: async (fn: any) => {
      txCount += 1;
      return fn({
        get: (ref: any) => ref.get(),
        set: (ref: any, data: any, opts?: any) => ref.set(data, opts),
      });
    },
  };
  return db;
}

class MemoryStorage implements ISessionStorage {
  public map = new Map<number, SerializedSession>();
  public deleted: number[] = [];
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
    this.map.delete(chatId);
    this.deleted.push(chatId);
  }
  async loadAllSessions(): Promise<SerializedSession[]> {
    return Array.from(this.map.values());
  }
}

async function runAuditFixesTests() {
  console.log("==================================================================");
  console.log("🛡️ AUDIT TUZATISHLARI REGRESSIYA TESTLARI");
  console.log("==================================================================");

  // 1. ALL 73 public quizzes pass Telegram 300-char question, 100-char option, 200-char explanation limits
  console.log("\n1. Barcha 73 ta umumiy quizning Telegram Poll limitlari (t_67 tuzatilishi)...");
  for (const quiz of allQuizzes) {
    const total = quiz.questions.length;
    quiz.questions.forEach((q, idx) => {
      const worstPrefix = `[${total}/${total}] `;
      assert.ok(
        (worstPrefix + q.question).length <= 300,
        `${quiz.id}#${idx + 1} (${q.id}) savol uzunligi > 300`
      );
      q.options.forEach((opt) => {
        assert.ok(opt.length > 0 && opt.length <= 100, `${quiz.id}/${q.id} variant > 100`);
      });
      if (q.explanation) {
        assert.ok(q.explanation.length <= 200, `${quiz.id}/${q.id} izoh > 200`);
      }
    });
  }
  assert.equal(clampTelegramText("a".repeat(350), 300).length, 300);
  assert.equal(clampTelegramText("b".repeat(250), 200).length, 200);
  console.log(`  ✅ Barcha ${allQuizzes.length} ta quiz (0 ta limit xatosi) va clampTelegramText tasdiqlandi`);

  // 2. Paused session 24h TTL auto-cleanup + pausedSessionId returned for active paused sessions
  console.log("\n2. Pauzadagi sessiya 24 soatlik TTL va quick-action sessionId...");
  const storage = new MemoryStorage();
  const sampleQuiz: Quiz = {
    id: "AUDIT_Q1",
    title: "Audit Sample",
    description: "Audit test",
    questions: [
      {
        id: "aq_1",
        question: "A".repeat(320),
        options: ["1", "2", "3", "4"],
        correctOptionId: 0,
        explanation: "E".repeat(250),
        timeLimitSeconds: 20,
      },
      {
        id: "aq_2",
        question: "Ikkinchi savol?",
        options: ["A", "B", "C", "D"],
        correctOptionId: 1,
        timeLimitSeconds: 20,
      },
    ],
  };

  // Seed 1 stale (>24h) paused session and 1 fresh (<24h) paused session
  storage.map.set(70001, {
    sessionId: "stale_s1",
    chatId: 70001,
    quiz: sampleQuiz,
    status: "paused",
    currentQuestionIndex: 0,
    consecutiveUnansweredCount: 3,
    participants: [],
    answeredUsers: [],
    savedAt: Date.now() - QuizManager.PAUSED_SESSION_TTL_MS - 60_000,
    version: 3,
  });
  storage.map.set(70002, {
    sessionId: "fresh_s2",
    chatId: 70002,
    quiz: sampleQuiz,
    status: "paused",
    currentQuestionIndex: 0,
    consecutiveUnansweredCount: 3,
    participants: [],
    answeredUsers: [],
    savedAt: Date.now() - 60_000,
    version: 3,
  });

  const sentMsgs: Array<{ chatId: number; text: string }> = [];
  const sentPolls: Array<{ question: string; explanation?: string }> = [];
  const mockApi: TelegramApiSender = {
    async sendMessage(chatId, text) {
      sentMsgs.push({ chatId, text });
      return { message_id: 100 + sentMsgs.length };
    },
    async sendPoll(_chatId, question, _opts, extra) {
      sentPolls.push({ question, explanation: extra?.explanation });
      return { message_id: 200, poll: { id: "audit_poll_1" } };
    },
    async stopPoll() {
      return {};
    },
  };

  const manager = new QuizManager(storage);
  await manager.loadPersistedSessions(mockApi);
  assert.equal(manager.getSession(70001), undefined, "24 soatdan eski pauza tozalanishi kerak");
  assert.ok(storage.deleted.includes(70001), "Eski pauza bazadan ham o'chirilishi kerak");
  assert.ok(!sentMsgs.some((m) => m.chatId === 70001), "Eski pauza chatiga restart xabari yuborilmasin");
  assert.ok(manager.getSession(70002), "Yangi pauza (<24h) saqlanib qolishi kerak");

  // Starting on fresh paused chat returns pausedSessionId
  const blockedRes = await manager.startQuiz(70002, sampleQuiz, mockApi);
  assert.equal(blockedRes.success, false);
  assert.equal(blockedRes.pausedSessionId, "fresh_s2");

  // Starting on stale chat 70001 succeeds AND sendNextQuestion safely clamps >300 / >200 text!
  const okStart = await manager.startQuiz(70001, sampleQuiz, mockApi);
  assert.equal(okStart.success, true);
  const activeS = manager.getSession(70001)!;
  if (activeS.timer) clearTimeout(activeS.timer);
  await manager.sendNextQuestion(70001, mockApi);
  assert.equal(sentPolls.length, 1);
  assert.equal(sentPolls[0].question.length, 300);
  assert.equal(sentPolls[0].explanation?.length, 200);
  await manager.stopQuiz(70001, mockApi);
  await manager.stopQuiz(70002, mockApi);

  // Group paused session expires after 30 minutes (not 24h), while fresh (<30m) group pause stays paused
  storage.map.set(-10070003, {
    sessionId: "stale_grp_35m",
    chatId: -10070003,
    quiz: sampleQuiz,
    status: "paused",
    currentQuestionIndex: 0,
    consecutiveUnansweredCount: 3,
    participants: [],
    answeredUsers: [],
    savedAt: Date.now() - QuizManager.GROUP_PAUSED_SESSION_TTL_MS - 5 * 60_000,
    version: 3,
  });
  storage.map.set(-10070004, {
    sessionId: "fresh_grp_10m",
    chatId: -10070004,
    quiz: sampleQuiz,
    status: "paused",
    currentQuestionIndex: 0,
    consecutiveUnansweredCount: 3,
    participants: [],
    answeredUsers: [],
    savedAt: Date.now() - 10 * 60_000,
    version: 3,
  });
  await manager.loadPersistedSessions(mockApi);
  assert.equal(manager.getSession(-10070003), undefined, "Guruhda 30 daqiqadan eski pauza tozalanishi kerak");
  assert.ok(manager.getSession(-10070004), "Guruhda 10 daqiqalik pauza saqlanishi kerak");
  // Simulate in-memory group pause aging past 30 min -> startQuiz auto-clears and starts new quiz
  manager.getSession(-10070004)!.pausedAt = Date.now() - QuizManager.GROUP_PAUSED_SESSION_TTL_MS - 1000;
  const autoRecovered = await manager.startQuiz(-10070004, sampleQuiz, mockApi);
  assert.equal(autoRecovered.success, true, "30 daqiqadan oshgan guruh pauzasi startQuiz da avtomatik tozalanib yangi test boshlanishi kerak");
  await manager.stopQuiz(-10070004, mockApi);
  console.log("  ✅ Shaxsiy 24h / guruh 30m pauza TTL, pausedSessionId va sendPoll clamp himoyasi ishladi");

  // 3. Broadcast blocked private user updates bot_users (NOT telegram_groups!) + concurrent lock
  console.log("\n3. Broadcast chatId > 0 bugi va parallel broadcast blokirovkasi...");
  const db = createCountingFirestore();
  setCustomFirestoreDb(db);
  resetFirestoreState();
  setCustomFirestoreDb(db);
  resetTrackerThrottleForTest();

  db.rows(FIRESTORE_COLLECTIONS.USERS).set("555100", {
    userId: 555100,
    firstName: "BlockedUser",
    privateChatActive: true,
  });

  const failingUserApi = {
    async sendMessage() {
      throw { description: "Forbidden: bot was blocked by the user" };
    },
  };

  const bcRes = await executeBroadcast(
    { target: "private_users", message: "Test xabar", adminUser: "admin" },
    failingUserApi
  );
  assert.equal(bcRes.failed, 1);
  // Give async catch handler a tick
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(
    db.rows(FIRESTORE_COLLECTIONS.GROUPS).has("555100"),
    false,
    "Shaxsiy user ID si telegram_groups ga yozilmasligi shart!"
  );
  assert.equal(
    db.rows(FIRESTORE_COLLECTIONS.USERS).get("555100").privateChatActive,
    false,
    "Bloklagan user privateChatActive=false bo'lishi kerak"
  );

  // Concurrent broadcast lock
  let releaseFirst!: () => void;
  const slowApi = {
    async sendMessage() {
      await new Promise<void>((r) => {
        releaseFirst = r;
      });
    },
  };
  db.rows(FIRESTORE_COLLECTIONS.USERS).set("555101", {
    userId: 555101,
    firstName: "SlowUser",
    privateChatActive: true,
  });
  const firstRun = executeBroadcast(
    { target: "private_users", message: "Birinchi", adminUser: "admin" },
    slowApi
  );
  await new Promise((r) => setTimeout(r, 15));
  await assert.rejects(
    executeBroadcast({ target: "private_users", message: "Ikkinchi", adminUser: "admin" }, slowApi),
    BroadcastInProgressError
  );
  releaseFirst();
  await firstRun;
  console.log("  ✅ Broadcast private user bugi tuzatildi va parallel dublikat bloklandi");

  // 4. Firestore write-amplification throttle
  console.log("\n4. trackGroupEvent va trackUserEvent write-throttle tekshiruvi...");
  const db2 = createCountingFirestore();
  setCustomFirestoreDb(db2);
  resetTrackerThrottleForTest();

  for (let i = 0; i < 10; i++) {
    await trackGroupEvent(-100999, { title: "Kimyo Guruh", type: "supergroup" });
    await trackUserEvent(999111, { firstName: "Aziz", username: "aziz_chem" });
  }
  assert.equal(db2.getTxCount(), 2, "10 marta bir xil heartbeat faqat 1+1=2 ta Firestore tranzaksiya bajarishi kerak");

  // Title change or critical status change MUST bypass throttle
  await trackGroupEvent(-100999, { title: "Yangi Nomi", type: "supergroup" });
  await trackGroupEvent(-100999, { status: "kicked" });
  await trackUserEvent(999111, { privateChatActive: true });
  assert.equal(db2.getTxCount(), 5, "Nom/status/privateChatActive o'zgarishi darhol yozilishi shart");
  console.log("  ✅ Firestore write-throttle 10x→1x qisqartirdi, kritik o'zgarishlarni o'tkazib yubormadi");

  // 5. VIP private user /natijalar friendly message & inline query offset pagination (>50 results)
  console.log("\n5. VIP /natijalar xabari va inlineQuery next_offset sahifalashi...");
  resetShellStateForTest();
  resetBotSettingsState();
  await setPublicPrivateAccess(777555, { enabled: true, durationDays: null, grantedBy: "admin" });

  const vipReplies: Array<{ text: string; options?: any }> = [];
  const vipCtx: any = {
    chat: { id: 777555, type: "private" },
    from: { id: 777555, first_name: "VIPUser" },
    reply: async (text: string, options?: any) => {
      vipReplies.push({ text, options });
      return { message_id: 1 };
    },
  };
  await handleMyStatsCommand(vipCtx);
  assert.equal(vipReplies.length, 1);
  assert.ok(vipReplies[0].text.includes("yopiq kurs"), "VIP foydalanuvchiga tushunarli xabar chiqishi kerak");
  assert.ok(!vipReplies[0].text.includes("yopiq kurs ishtirokchilari uchun ochiq"), "Bot yopiq xabari chiqmasligi kerak");

  // Inline query page 1 (offset 0) & page 2 (offset 50) cover all 73 public quizzes
  let page1: any[] = [];
  let page1Opts: any = {};
  await handleInlineQuery({
    from: { id: 777555 },
    me: { username: "jdakimyoquizbot" },
    inlineQuery: { from: { id: 777555 }, query: "", offset: "" },
    answerInlineQuery: async (res: any[], opts: any) => {
      page1 = res;
      page1Opts = opts;
    },
  } as any);
  assert.equal(page1.length, 50);
  assert.equal(page1Opts.next_offset, "50");

  let page2: any[] = [];
  let page2Opts: any = {};
  await handleInlineQuery({
    from: { id: 777555 },
    me: { username: "jdakimyoquizbot" },
    inlineQuery: { from: { id: 777555 }, query: "", offset: "50" },
    answerInlineQuery: async (res: any[], opts: any) => {
      page2 = res;
      page2Opts = opts;
    },
  } as any);
  assert.equal(page2.length, allQuizzes.length - 50);
  assert.equal(page2Opts.next_offset, undefined);
  console.log(`  ✅ VIP /natijalar va inlineQuery sahifalashi (50 + ${page2.length} = ${allQuizzes.length}) ishladi`);

  // 6. POST /api/auth/telegram rate-limit & Cache-Control: no-store
  console.log("\n6. POST /api/auth/telegram rate-limit va Cache-Control tekshiruvi...");
  const envCfg: EnvConfig = {
    BOT_TOKEN: "123456:ABC-DEF1234ghIkl-zyx57W2v1u123ew11",
    PORT: 0,
    NODE_ENV: "test",
    ADMIN_SESSION_SECRET: "audit_fixes_secret_key_at_least_32_characters_long",
    ADMIN_TELEGRAM_ID: "12345",
  };
  const app = express();
  app.use(express.json());
  app.use("/api", createAdminRouter(envCfg));
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as any).port;

  try {
    let lastStatus = 0;
    let cacheHeader = "";
    for (let i = 0; i < 26; i++) {
      const r = await fetch(`http://127.0.0.1:${port}/api/auth/telegram`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Forwarded-For": "203.0.113.77" },
        body: JSON.stringify({ id: "999", hash: "bad", auth_date: "1" }),
      });
      lastStatus = r.status;
      if (i === 0) cacheHeader = r.headers.get("cache-control") || "";
    }
    assert.ok(cacheHeader.includes("no-store"), "Cache-Control: no-store bo'lishi shart");
    assert.equal(lastStatus, 429, "26-urinishda 429 TOO_MANY_ATTEMPTS qaytishi shart");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  console.log("  ✅ /api/auth/telegram Cache-Control: no-store va 429 rate-limit tasdiqlandi");

  console.log("\n==================================================================");
  console.log("🎉 BARCHA AUDIT TUZATISHLARI TESTLARI (6/6) MUVAFFAQIYATLI O'TDI!");
  console.log("==================================================================");
}

runAuditFixesTests().catch((err) => {
  console.error("❌ AUDIT TEST FAILED:", err);
  process.exit(1);
});
