import assert from "node:assert/strict";
import http from "node:http";
import express from "express";
import { FieldValue } from "firebase-admin/firestore";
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
  resolveTrackShell,
  setPublicPrivateAccess,
  updateKursParticipant,
} from "../src/shell/shell.js";
import { trackUserEvent, getUsersList } from "../src/tracking/tracker.js";
import { handleStart } from "../src/bot/handlers/start.js";
import { handleMenuCommand, startQuizById } from "../src/bot/handlers/quiz.js";
import { handleMenuCallback } from "../src/bot/handlers/menu.js";
import { handleHelp } from "../src/bot/handlers/help.js";
import { quizManager } from "../src/quiz/quizManager.js";
import { allQuizzes } from "../src/quiz/questions.js";
import { createAdminRouter } from "../src/server/adminRoutes.js";
import { createAdminSessionToken } from "../src/server/adminAuth.js";
import { ADMIN_GOOGLE_EMAIL } from "../src/server/googleAuth.js";
import { EnvConfig } from "../src/config/env.js";
import { GET as bffUsersGet } from "../admin/app/api/users/route.js";
import { PATCH as bffUserPublicAccessPatch } from "../admin/app/api/users/[userId]/public-access/route.js";

function createInMemoryFirestore() {
  const collections = new Map<string, Map<string, any>>();
  const deleteSentinel = FieldValue.delete();
  const isDeleteSentinel = (v: unknown): boolean => {
    if (!v || typeof v !== "object") return false;
    if (v === deleteSentinel) return true;
    const maybe = v as { isEqual?: (other: unknown) => boolean; constructor?: { name?: string } };
    if (typeof maybe.isEqual === "function" && maybe.isEqual(deleteSentinel)) return true;
    return maybe.constructor?.name === "DeleteTransform";
  };

  const applyPatchWithDeletes = (target: Record<string, any>, patch: Record<string, any>) => {
    for (const [k, v] of Object.entries(patch)) {
      if (isDeleteSentinel(v)) {
        delete target[k];
      } else {
        target[k] = v;
      }
    }
    return target;
  };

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
              const prev = options?.merge ? { ...(colMap.get(String(id)) || {}) } : {};
              const next = applyPatchWithDeletes(prev, JSON.parse(JSON.stringify(data)));
              for (const [k, v] of Object.entries(data)) {
                if (isDeleteSentinel(v)) {
                  delete next[k];
                }
              }
              colMap.set(String(id), next);
            },
            async delete() {
              colMap.delete(String(id));
            },
          };
        },
      };
    },
    _collections: collections,
  };
}

function makeMockCtx(opts: {
  chatId: number;
  chatType: "private" | "group" | "supergroup";
  userId: number;
  firstName?: string;
  text?: string;
  match?: string;
  callbackData?: string;
}) {
  const replies: Array<{ text: string; options?: any }> = [];
  const edits: Array<{ text: string; options?: any }> = [];
  const alerts: Array<{ text?: string; show_alert?: boolean }> = [];
  const sentPolls: any[] = [];
  const sentMessages: Array<{ chatId: number; text: string }> = [];

  const api: any = {
    async getChatMemberCount() {
      // Simulate tiny group (<12) to verify private VIP bypasses groupSizeGuard
      return 1;
    },
    async sendMessage(chatId: number, text: string, extra?: any) {
      sentMessages.push({ chatId, text });
      return { message_id: 900 + sentMessages.length, chat: { id: chatId }, text, ...extra };
    },
    async sendPoll(chatId: number, question: string, options: string[]) {
      sentPolls.push({ chatId, question, options });
      return {
        message_id: 800 + sentPolls.length,
        poll: { id: `poll_${sentPolls.length}`, options: options.map(() => ({ voter_count: 0 })) },
      };
    },
  };

  const ctx: any = {
    chat: { id: opts.chatId, type: opts.chatType, title: opts.chatType === "private" ? undefined : "Test Group" },
    from: { id: opts.userId, first_name: opts.firstName || "TestUser", is_bot: false },
    message: opts.text !== undefined ? { text: opts.text, message_id: 100 } : undefined,
    match: opts.match,
    callbackQuery: opts.callbackData
      ? {
          id: "cb_1",
          data: opts.callbackData,
          message: { message_id: 200, chat: { id: opts.chatId, type: opts.chatType } },
        }
      : undefined,
    api,
    async reply(text: string, options?: any) {
      replies.push({ text, options });
      return { message_id: 100 + replies.length };
    },
    async editMessageText(text: string, options?: any) {
      edits.push({ text, options });
      return { message_id: 200 };
    },
    async answerCallbackQuery(payload?: any) {
      alerts.push(payload || {});
      return true;
    },
  };

  return { ctx, api, replies, edits, alerts, sentPolls, sentMessages };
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

async function runTests() {
  console.log("=== Test Suite: Private VIP Public-Test Access ===\n");

  const memDb = createInMemoryFirestore();
  setCustomFirestoreDb(memDb as any);
  resetFirestoreState();
  setCustomFirestoreDb(memDb as any);
  resetShellStateForTest();
  resetBotSettingsState();
  clearKursDarslarForTest();

  await uploadKursBankToFirestore({
    darslar: [
      {
        dars: 1,
        trackId: "k0_ch1",
        tur: "dars",
        mavzu: "Kirish darsi",
        testlar: [
          {
            id: "vip_k0_q1",
            savol: "Kimyo fani nimani o'rganadi?",
            variantlar: { A: "Moddalarni", B: "Sonlarni", C: "Tarixni", D: "Tilni" },
            javob: "A",
            yechim: "Moddalarni o'rganadi.",
          },
        ],
      },
    ],
  });
  await loadKursDarslarFromFirestore();

  const vipUserId = 880001;
  const dualUserId = 880002;
  const blockedUserId = 880003;

  // 1. Non-course user before grant is rejected in private chat
  const beforeCtx = makeMockCtx({ chatId: vipUserId, chatType: "private", userId: vipUserId, text: "/start" });
  const shellBefore = await resolveTrackShell(beforeCtx.ctx);
  assert.equal(shellBefore.shell, "yopiq");
  assert.equal((shellBefore as any).reason, "not_participant");

  await handleStart(beforeCtx.ctx);
  assert.ok(beforeCtx.replies.some((r) => r.text.includes("@jdaquiz") && r.text.includes("VIP")));
  const strangerBtns = beforeCtx.replies[0].options.reply_markup.inline_keyboard.flat();
  assert.ok(strangerBtns.some((b: any) => b.url?.includes("startgroup=true")), "Guruhga qo'shish tugmasi bo'lishi kerak");
  assert.ok(strangerBtns.some((b: any) => b.url === "https://t.me/jdaquiz"), "@jdaquiz tugmasi bo'lishi kerak");
  assert.ok(strangerBtns.some((b: any) => b.url === "https://t.me/jdaquizkod"), "@jdaquizkod tugmasi bo'lishi kerak");
  assert.ok(strangerBtns.some((b: any) => String(b.text || "").includes("VIP olish")), "VIP olish tugmasi bo'lishi kerak");

  // 2. Grant VIP access (no course enrollment)
  const granted = await setPublicPrivateAccess(vipUserId, {
    enabled: true,
    durationDays: 30,
    firstName: "Ali VIP",
    grantedBy: ADMIN_GOOGLE_EMAIL,
  });
  assert.equal(granted.enabled, true);
  assert.ok(granted.expiresAt, "30-day VIP grant should compute expiresAt");

  // trackUserEvent merge should NOT clobber publicPrivateAccess
  await trackUserEvent(vipUserId, {
    firstName: "Ali VIP",
    lastName: null,
    username: "ali_vip",
    privateChatActive: true,
  });

  const shellVip = await resolveTrackShell(beforeCtx.ctx);
  assert.equal(shellVip.shell, "asosiy");
  assert.equal((shellVip as any).hasPublicPrivateAccess, true);

  // 3. /start and /menu show lightweight code-only VIP card (no 73-test catalog!)
  const startVip = makeMockCtx({ chatId: vipUserId, chatType: "private", userId: vipUserId, text: "/start" });
  await handleStart(startVip.ctx);
  assert.ok(startVip.replies[0].text.includes("Shaxsiy VIP rejim faol"));
  assert.ok(!startVip.replies[0].text.includes("Ommaviy testlar katalogi"), "73 talik katalog ko'rsatilmasligi kerak");
  const startButtons = startVip.replies[0].options.reply_markup.inline_keyboard.flat();
  assert.ok(startButtons.some((b: any) => b.url === "https://t.me/jdaquizkod"));
  assert.ok(startButtons.some((b: any) => b.url === "https://t.me/jdaquiz"));

  const menuVip = makeMockCtx({ chatId: vipUserId, chatType: "private", userId: vipUserId, text: "/menu" });
  await handleMenuCommand(menuVip.ctx);
  assert.ok(menuVip.replies[0].text.includes("Shaxsiy VIP rejim faol"));

  // Legacy category pagination callback still works gracefully if clicked from an old message
  const catCb = makeMockCtx({
    chatId: vipUserId,
    chatType: "private",
    userId: vipUserId,
    callbackData: "m:a:cat:boshqalar:0",
  });
  await handleMenuCallback(catCb.ctx);
  assert.equal(catCb.edits.length, 1);
  const catButtons = catCb.edits[0].options.reply_markup.inline_keyboard.flat();
  assert.ok(catButtons.some((b: any) => b.callback_data === "m:a:run:amino_acids"));

  // 4. Launch a groupOnly public quiz in private chat (checkGroupSize skipped!)
  const launchCtx = makeMockCtx({
    chatId: vipUserId,
    chatType: "private",
    userId: vipUserId,
    text: "/quiz_amino_acids",
  });
  await startQuizById(launchCtx.ctx, "amino_acids");
  assert.ok(
    launchCtx.sentMessages.some((m) => m.text.includes("boshlandi")),
    "VIP user should start groupOnly public quiz in private chat"
  );
  assert.equal(quizManager.getSession(vipUserId)?.quiz.id, "amino_acids");
  await quizManager.stopQuiz(vipUserId, launchCtx.api);

  // /help renders private VIP help
  const helpVip = makeMockCtx({ chatId: vipUserId, chatType: "private", userId: vipUserId, text: "/help" });
  await handleHelp(helpVip.ctx);
  assert.ok(helpVip.replies[0].text.includes("(VIP)"));

  // 5. Private VIP without course access MUST still be blocked from course lessons!
  const courseAttempt = makeMockCtx({
    chatId: vipUserId,
    chatType: "private",
    userId: vipUserId,
    text: "/quiz_KURS_D01",
  });
  await startQuizById(courseAttempt.ctx, "KURS_D01");
  assert.equal(courseAttempt.sentMessages.length, 0);
  assert.ok(courseAttempt.replies.some((r) => r.text.includes("kursi guruhlari")));

  // 6. Dual-access user (course participant + VIP public access) sees both!
  await addKursParticipant({ userId: dualUserId, name: "Dual Student", tracks: ["k0_ch1"] });
  await setPublicPrivateAccess(dualUserId, { enabled: true, durationDays: null, grantedBy: ADMIN_GOOGLE_EMAIL });

  const dualStart = makeMockCtx({ chatId: dualUserId, chatType: "private", userId: dualUserId, text: "/start" });
  await handleStart(dualStart.ctx);
  const dualBtns = dualStart.replies[0].options.reply_markup.inline_keyboard.flat();
  assert.ok(!dualBtns.some((b: any) => b.callback_data === "m:a:home"), "Course + VIP menyuda ortiqcha 73-test katalog tugmasi bo'lmasligi kerak");

  // Dual user can launch public quiz directly in private chat
  const dualPublicLaunch = makeMockCtx({
    chatId: dualUserId,
    chatType: "private",
    userId: dualUserId,
    text: "/quiz_amino_acids",
  });
  await startQuizById(dualPublicLaunch.ctx, "amino_acids");
  assert.ok(
    dualPublicLaunch.sentMessages.some((m) => m.text.includes("boshlandi")),
    "Dual user should start public quiz in private chat"
  );
  assert.equal(quizManager.getSession(dualUserId)?.quiz.id, "amino_acids");
  await quizManager.stopQuiz(dualUserId, dualPublicLaunch.api);

  // Dual user clicking m:a:home sees Back to Course button
  const dualPublicMenuCb = makeMockCtx({
    chatId: dualUserId,
    chatType: "private",
    userId: dualUserId,
    callbackData: "m:a:home",
  });
  await handleMenuCallback(dualPublicMenuCb.ctx);
  assert.ok(
    dualPublicMenuCb.edits[0].options.reply_markup.inline_keyboard
      .flat()
      .some((b: any) => b.callback_data === "m:k:home")
  );

  // 7. Blocked course participant stays blocked even if VIP public access is set
  await addKursParticipant({
    userId: blockedUserId,
    name: "Blocked Student",
    tracks: ["k0_ch1"],
  });
  await updateKursParticipant(blockedUserId, { bloklangan: true });
  await setPublicPrivateAccess(blockedUserId, { enabled: true, durationDays: null, grantedBy: ADMIN_GOOGLE_EMAIL });
  const blockedCtx = makeMockCtx({ chatId: blockedUserId, chatType: "private", userId: blockedUserId });
  const blockedShell = await resolveTrackShell(blockedCtx.ctx);
  assert.equal(blockedShell.shell, "yopiq");
  assert.equal((blockedShell as any).reason, "blocked");

  // 8. Expired VIP access is automatically rejected
  const expiredUserId = 880004;
  await memDb.collection(FIRESTORE_COLLECTIONS.BOT_USERS).doc(String(expiredUserId)).set({
    userId: expiredUserId,
    firstName: "Expired User",
    publicPrivateAccess: true,
    publicPrivateExpiresAt: new Date(Date.now() - 60_000).toISOString(),
    lastActivity: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  });
  const expiredCtx = makeMockCtx({ chatId: expiredUserId, chatType: "private", userId: expiredUserId });
  const expiredShell = await resolveTrackShell(expiredCtx.ctx);
  assert.equal(expiredShell.shell, "yopiq");
  assert.equal((expiredShell as any).reason, "not_participant");

  // 9. Admin Express + BFF route verification (PATCH /api/users/:userId/public-access & GET /api/users?vipOnly=true)
  const secret = "vip_test_admin_session_secret_1234567890_secure";
  const adminToken = createAdminSessionToken(ADMIN_GOOGLE_EMAIL, ADMIN_GOOGLE_EMAIL, secret);
  const testEnv: EnvConfig = {
    BOT_TOKEN: "123456:ABC-DEF1234ghIkl-zyx57W2v1u123ew11",
    PORT: 0,
    NODE_ENV: "test",
    ADMIN_SESSION_SECRET: secret,
  };

  const app = express();
  app.use(express.json());
  app.use("/api", createAdminRouter(testEnv, beforeCtx.api));

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const addr = server.address() as any;
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const prevRenderUrl = process.env.RENDER_API_URL;
  process.env.RENDER_API_URL = baseUrl;

  try {
    // List only VIPs via BFF
    const listReq = makeBffReq("http://localhost:3000/api/users?vipOnly=true", "GET", undefined, adminToken);
    const listRes = await bffUsersGet(listReq);
    assert.equal(listRes.status, 200);
    const listBody = await listRes.json();
    assert.equal(listBody.ok, true);
    assert.ok(listBody.users.some((u: any) => String(u.userId) === String(vipUserId)));
    assert.ok(!listBody.users.some((u: any) => String(u.userId) === String(expiredUserId)));
    assert.ok(typeof listBody.vipCount === "number" && listBody.vipCount >= 2);

    // Grant new user via BFF PATCH
    const newVipId = 880099;
    const grantReq = makeBffReq(
      `http://localhost:3000/api/users/${newVipId}/public-access`,
      "PATCH",
      { enabled: true, durationDays: 7, firstName: "Yangi VIP" },
      adminToken
    );
    const grantRes = await bffUserPublicAccessPatch(grantReq, {
      params: Promise.resolve({ userId: String(newVipId) }),
    });
    assert.equal(grantRes.status, 200);
    const grantBody = await grantRes.json();
    assert.equal(grantBody.ok, true);
    assert.equal(grantBody.enabled, true);

    const grantedCtx = makeMockCtx({ chatId: newVipId, chatType: "private", userId: newVipId });
    const grantedShell = await resolveTrackShell(grantedCtx.ctx);
    assert.equal(grantedShell.shell, "asosiy");
    assert.equal((grantedShell as any).hasPublicPrivateAccess, true);

    // Revoke via BFF PATCH
    const revokeReq = makeBffReq(
      `http://localhost:3000/api/users/${newVipId}/public-access`,
      "PATCH",
      { enabled: false },
      adminToken
    );
    const revokeRes = await bffUserPublicAccessPatch(revokeReq, {
      params: Promise.resolve({ userId: String(newVipId) }),
    });
    assert.equal(revokeRes.status, 200);
    const revokeBody = await revokeRes.json();
    assert.equal(revokeBody.enabled, false);

    const afterRevokeShell = await resolveTrackShell(grantedCtx.ctx);
    assert.equal(afterRevokeShell.shell, "yopiq");

    // Verify tracker preserves VIP fields cleanly when scanning
    const directVipList = await getUsersList({ vipOnly: true });
    assert.ok(directVipList.users.some((u) => Number(u.userId) === vipUserId));
    assert.ok(!directVipList.users.some((u) => Number(u.userId) === newVipId));
  } finally {
    process.env.RENDER_API_URL = prevRenderUrl;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  console.log("✅ ALL VIP PUBLIC-TEST PRIVATE ACCESS TESTS PASSED!");
}

runTests().catch((err) => {
  console.error("❌ TEST FAILED:", err);
  process.exit(1);
});
