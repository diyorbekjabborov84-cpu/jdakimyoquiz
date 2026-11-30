import assert from "node:assert/strict";
import http from "node:http";
import express from "express";
import {
  formatKursQuizId,
  parseKursQuizId,
  isKursQuizId,
  getKursFirestoreDocId,
  getAllKursTracksMeta,
} from "../src/kurs/kursCatalog.js";
import {
  normalizeExternalKursBankInput,
  validateKursDarslarPayload,
  loadKursDarslarFromFirestore,
  getKursQuizById,
  getKursItemByQuizId,
  getKursTracksSummary,
  clearKursDarslarForTest,
} from "../src/kurs/kursRepository.js";
import { uploadKursBankToFirestore } from "../src/kurs/yuklaScript.js";
import {
  setCustomFirestoreDb,
  resetFirestoreState,
  FIRESTORE_COLLECTIONS,
} from "../src/firebase/firestore.js";
import {
  setGroupShellMode,
  resolveTrackShell,
  addKursParticipant,
  updateKursParticipant,
  resetShellStateForTest,
} from "../src/shell/shell.js";
import { resetBotSettingsState } from "../src/settings/botSettings.js";
import { handleStart } from "../src/bot/handlers/start.js";
import {
  handleQuizCommand,
  handleStopQuizCommand,
  handleResumeQuizCommand,
  startQuizById,
} from "../src/bot/handlers/quiz.js";
import { handleMenuCallback } from "../src/bot/handlers/menu.js";
import { handleInlineQuery } from "../src/bot/handlers/inlineQuery.js";
import { sendGroupWelcomeMessage } from "../src/bot/handlers/groupWelcome.js";
import { quizManager, TelegramApiSender } from "../src/quiz/quizManager.js";
import { createAdminRouter } from "../src/server/adminRoutes.js";
import { createAdminSessionToken } from "../src/server/adminAuth.js";
import { ADMIN_GOOGLE_EMAIL } from "../src/server/googleAuth.js";
import { EnvConfig } from "../src/config/env.js";

function createMockFirestore() {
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

  return {
    async runTransaction(fn: (tx: any) => Promise<any>) {
      const tx = {
        get: async (docRef: any) => docRef.get(),
        set: (docRef: any, data: any, opts?: any) => docRef.set(data, opts),
      };
      return fn(tx);
    },
    collection: (name: string) => {
      const colMap = getCol(name);
      return {
        ...makeQuery(colMap),
        add: async (data: any) => {
          const autoId = `auto_${colMap.size + 1}`;
          colMap.set(autoId, JSON.parse(JSON.stringify(data)));
          return { id: autoId };
        },
        doc: (docId: string) => ({
          get: async () => {
            const exists = colMap.has(docId);
            return {
              id: docId,
              exists,
              data: () => (exists ? JSON.parse(JSON.stringify(colMap.get(docId))) : undefined),
            };
          },
          set: async (data: any, opts?: { merge?: boolean }) => {
            const clean = JSON.parse(JSON.stringify(data));
            if (opts?.merge && colMap.has(docId)) {
              colMap.set(docId, { ...colMap.get(docId), ...clean });
            } else {
              colMap.set(docId, clean);
            }
          },
          delete: async () => {
            colMap.delete(docId);
          },
        }),
      };
    },
  };
}

class MockApi implements TelegramApiSender {
  public memberships = new Map<string, string>();
  public sentMessages: Array<{ chatId: number | string; text: string; other?: any }> = [];
  public sentPolls: Array<{ chatId: number | string; question: string; options: string[]; messageId: number; pollId: string }> = [];
  private nextId = 100;

  async getChatMemberCount() {
    return 5;
  }
  async getChatMember(chatId: number | string, userId: number) {
    const status = this.memberships.get(`${chatId}:${userId}`) || "left";
    return { status, user: { id: userId } };
  }
  async sendPoll(chatId: number | string, question: string, options: string[]) {
    const id = this.nextId++;
    const pollId = `mc_poll_${id}`;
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
}

function makeCtx(opts: {
  chatId: number;
  chatType: "private" | "group" | "supergroup";
  userId: number;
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
    chat: { id: opts.chatId, type: opts.chatType, title: "Multi Course Test" },
    from: { id: opts.userId, first_name: "Talaba" },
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
      return { message_id: 500 };
    },
    editMessageText: async (text: string, other?: any) => {
      edits.push({ text, other });
      return { message_id: 500 };
    },
    answerCallbackQuery: async (a?: { text?: string; show_alert?: boolean }) => {
      if (a) alerts.push(a);
    },
  };
}

function makeInlineCtx(userId: number, query: string) {
  let answered: any[] = [];
  return {
    from: { id: userId, first_name: "Student" },
    me: { username: "jdakimyoquizbot" },
    inlineQuery: { from: { id: userId }, query },
    answerInlineQuery: async (results: any[]) => {
      answered = results;
    },
    getResults: () => answered,
  };
}

function makeSyntheticQuestions(prefix: string, count = 4) {
  return Array.from({ length: count }, (_, i) => ({
    id: `${prefix}_q${i + 1}`,
    savol: `${prefix} sintetik savol #${i + 1} (H<sub>2</sub>O)?`,
    variantlar: { A: "1", B: "2", C: "3", D: "4" },
    javob: (["A", "B", "C", "D"] as const)[i % 4],
    yechim: `<i>Izoh</i> H<sub>2</sub>O #${i + 1}`,
  }));
}

async function runMultiCourseTests() {
  console.log("=== 2-BOSQICH: KO'P KURSLI (k0_ch1, k0_ch2, org_0) TESTLAR ===\n");
  resetFirestoreState();
  resetShellStateForTest();
  resetBotSettingsState();
  clearKursDarslarForTest();

  const mockDb = createMockFirestore();
  setCustomFirestoreDb(mockDb as any);
  const api = new MockApi();

  // 1. Katalog va ID formatlash / tahlil
  console.log("1. Katalog, ID formatlari va Firestore docId mosligi...");
  assert.equal(getAllKursTracksMeta().length, 3);
  assert.equal(formatKursQuizId(1), "KURS_D01");
  assert.equal(formatKursQuizId(1, "k0_ch1", "masala"), "KURS_M01");
  assert.equal(formatKursQuizId(2, "k0_ch1", "nazorat"), "KURS_N02");
  assert.equal(formatKursQuizId(17, "k0_ch2", "dars"), "K02_D17");
  assert.equal(formatKursQuizId(3, "org_0", "dars"), "ORG0_D03");
  assert.equal(getKursFirestoreDocId("k0_ch1", "dars", 1), "1");
  assert.equal(getKursFirestoreDocId("k0_ch1", "masala", 1), "k0_ch1__masala__1");
  assert.equal(getKursFirestoreDocId("k0_ch2", "dars", 17), "k0_ch2__dars__17");
  assert.equal(getKursFirestoreDocId("org_0", "dars", 1), "org_0__dars__1");
  assert.deepEqual(parseKursQuizId("quiz_org0_d03"), {
    quizId: "ORG0_D03",
    trackId: "org_0",
    tur: "dars",
    dars: 3,
  });
  assert.equal(isKursQuizId("KK1_1"), false);
  assert.equal(isKursQuizId("K02_D17"), true);
  console.log("  ✅ Katalog va ID parser 100% to'g'ri");

  // 2. Har xil JSON formatlarni normallashtirish, yuklash va eski hujjatlarni o'qish
  console.log("\n2. Eski (trackId siz) + yangi track/masala/nazorat yuklash va o'qish...");
  // Eski formatdagi Firestore hujjati (trackId va tur maydonisiz)
  await mockDb.collection(FIRESTORE_COLLECTIONS.KURS_LESSONS).doc("1").set({
    dars: 1,
    mavzu: "Eski 1-dars moddalar",
    testlar: makeSyntheticQuestions("leg_d1", 4),
    mashqlar: ["Mashq 1"],
  });

  // Yassi masala JSON ({ toplam, masalalar }) -> k0_ch1 masala #1
  await uploadKursBankToFirestore(
    {
      toplam: "Atom masalalari (Sinov)",
      masalalar: makeSyntheticQuestions("masala1", 5),
    },
    { trackId: "k0_ch1", tur: "masala", dars: 1 }
  );

  // Yassi nazorat JSON (massiv variantlar + raqamli togri + otish_chegarasi_foiz: 67) -> k0_ch1 nazorat #1
  await uploadKursBankToFirestore(
    {
      nomi: "1-chorak yakuniy nazorat (Sinov)",
      otish_chegarasi_foiz: 67,
      savollar: [
        {
          id: "naz1_q1",
          savol: "Sinov nazorat savoli 1",
          variantlar: ["V0", "V1", "V2 (togri)", "V3"],
          togri: 2,
          izoh: "Yechim izohi H<sub>2</sub>SO<sub>4</sub>",
        },
        {
          id: "naz1_q2",
          savol: "Sinov nazorat savoli 2",
          variantlar: ["A0", "A1 (togri)", "A2", "A3"],
          togri: 1,
        },
      ],
    },
    { trackId: "k0_ch1", tur: "nazorat", dars: 1 }
  );

  // k0_ch2 (17-dars) va org_0 (1-dars) yuklash
  await uploadKursBankToFirestore({
    trackId: "k0_ch2",
    tur: "dars",
    darslar: [{ dars: 17, mavzu: "2-chorak: Oksidlar", testlar: makeSyntheticQuestions("k02_d17", 4) }],
  });
  await uploadKursBankToFirestore({
    trackId: "org_0",
    tur: "dars",
    darslar: [{ dars: 1, mavzu: "Organik kimyoga kirish", testlar: makeSyntheticQuestions("org_d1", 4) }],
  });

  const loadRes = await loadKursDarslarFromFirestore();
  assert.equal(loadRes.lessonsCount, 5);
  assert.equal(loadRes.quizzesCount, 5);

  const qLegD1 = getKursQuizById("KURS_D01")!;
  const qM1 = getKursQuizById("KURS_M01")!;
  const qN1 = getKursQuizById("KURS_N01")!;
  const qK02 = getKursQuizById("K02_D17")!;
  const qOrg1 = getKursQuizById("ORG0_D01")!;
  assert.equal(qLegD1.trackId, "k0_ch1");
  assert.equal(qM1.tur, "masala");
  assert.equal(qM1.questions[0].explanation, "Izoh H₂O #1");
  assert.equal(qN1.questions[0].correctOptionId, 2);
  assert.equal(qN1.questions[0].explanation, "Yechim izohi H₂SO₄");
  assert.equal(qN1.passThresholdPercent, 67);
  assert.equal(qK02.trackId, "k0_ch2");
  assert.equal(qOrg1.trackId, "org_0");
  assert.equal(getKursItemByQuizId("org0_d01")?.dars, 1);

  const badNorm = normalizeExternalKursBankInput({ darslar: [{ dars: 1, mavzu: "A", testlar: [] }] });
  assert.equal(validateKursDarslarPayload([{ dars: 1, trackId: "k0_ch1", mavzu: "A", testlar: [] }, { dars: 1, trackId: "org_0", mavzu: "B", testlar: [] }]).valid, true);
  assert.equal(badNorm.trackId, "k0_ch1");
  console.log("  ✅ Barcha formatlar va eski hujjat mosligi tekshirildi");

  // 3. Alohida guruhlar va qat'iy bo'lim izolatsiyasi
  console.log("\n3. Alohida yopiq guruhlar va bo'lim izolatsiyasi...");
  const gCh1 = -1003001;
  const gCh2 = -1003002;
  const gOrg = -1003003;
  const gAsosiy = -1003004;

  await setGroupShellMode(gCh1, "kurs_k0_ch1");
  await setGroupShellMode(gCh2, "kurs_k0_ch2");
  await setGroupShellMode(gOrg, "kurs_org_0");
  await setGroupShellMode(gAsosiy, "asosiy");

  // Group welcome test
  await sendGroupWelcomeMessage(makeCtx({ chatId: gOrg, chatType: "supergroup", userId: 1, api }) as any, gOrg);
  assert.ok(api.sentMessages.some((m) => m.chatId === gOrg && m.text.includes("Organik kimyo 0 dan")));

  // gCh1 faqat k0_ch1 ni ishlatadi (K02 va ORG0 rad etiladi)
  await startQuizById(makeCtx({ chatId: gCh1, chatType: "supergroup", userId: 1, isAdmin: true, api }) as any, "ORG0_D01");
  assert.equal(quizManager.isQuizActive(gCh1), false);
  await startQuizById(makeCtx({ chatId: gCh1, chatType: "supergroup", userId: 1, isAdmin: true, api }) as any, "KURS_M01");
  assert.equal(quizManager.isQuizActive(gCh1), true);
  await handleStopQuizCommand(makeCtx({ chatId: gCh1, chatType: "supergroup", userId: 1, isAdmin: true, api }) as any);

  // gCh2 faqat k0_ch2 ni ishlatadi
  await startQuizById(makeCtx({ chatId: gCh2, chatType: "supergroup", userId: 1, isAdmin: true, api }) as any, "KURS_D01");
  assert.equal(quizManager.isQuizActive(gCh2), false);
  await startQuizById(makeCtx({ chatId: gCh2, chatType: "supergroup", userId: 1, isAdmin: true, api }) as any, "K02_D17");
  assert.equal(quizManager.isQuizActive(gCh2), true);
  await handleStopQuizCommand(makeCtx({ chatId: gCh2, chatType: "supergroup", userId: 1, isAdmin: true, api }) as any);

  // gOrg faqat org_0 ni ishlatadi
  await startQuizById(makeCtx({ chatId: gOrg, chatType: "supergroup", userId: 1, isAdmin: true, api }) as any, "K02_D17");
  assert.equal(quizManager.isQuizActive(gOrg), false);
  await startQuizById(makeCtx({ chatId: gOrg, chatType: "supergroup", userId: 1, isAdmin: true, api }) as any, "ORG0_D01");
  assert.equal(quizManager.isQuizActive(gOrg), true);
  await handleStopQuizCommand(makeCtx({ chatId: gOrg, chatType: "supergroup", userId: 1, isAdmin: true, api }) as any);

  // Asosiy guruhda ORG0/K02 rad etiladi
  const ctxAsosiyOrg = makeCtx({ chatId: gAsosiy, chatType: "supergroup", userId: 1, api });
  await startQuizById(ctxAsosiyOrg as any, "ORG0_D01");
  assert.ok(ctxAsosiyOrg.replies[0].text.includes("Organik kimyo 0 dan"));
  console.log("  ✅ Guruh izolatsiyasi 100% ishladi");

  // 4. Shaxsiy chatda ruxsatlar (eski hujjat, ko'p track, guruh + manual birikmasi, bloklash)
  console.log("\n4. Shaxsiy chat ko'p kursli ruxsatlari...");
  const legacyUserId = 8101;
  await mockDb.collection(FIRESTORE_COLLECTIONS.KURS_PARTICIPANTS).doc(String(legacyUserId)).set({
    userId: legacyUserId,
    ism: "Eski O'quvchi",
    qoshilgan: "2026-04-01T00:00:00Z",
    qoshgan: "admin",
    bloklangan: false,
    // Ataylab tracks yo'q! Eski yozuv ["k0_ch1"] olishi shart
  });

  const legShell = await resolveTrackShell(
    makeCtx({ chatId: legacyUserId, chatType: "private", userId: legacyUserId, api }) as any
  );
  assert.deepEqual(legShell, {
    shell: "kurs",
    context: "private",
    trackId: "k0_ch1",
    allowedTracks: ["k0_ch1"],
  });

  // Eski o'quvchi ORG0_D01 boshlasa rad etiladi
  const ctxLegTryOrg = makeCtx({ chatId: legacyUserId, chatType: "private", userId: legacyUserId, api });
  await startQuizById(ctxLegTryOrg as any, "ORG0_D01");
  assert.equal(quizManager.isQuizActive(legacyUserId), false);
  assert.ok(ctxLegTryOrg.replies[0].text.includes("ruxsat yo‘q"));

  // Manual (k0_ch1) + guruh a'zoligi (gCh2 -> k0_ch2) birikishi!
  const dualUserId = 8102;
  await addKursParticipant({ userId: dualUserId, ism: "Dual O'quvchi", tracks: ["k0_ch1"] });
  api.memberships.set(`${gCh2}:${dualUserId}`, "member");

  const dualShell = await resolveTrackShell(
    makeCtx({ chatId: dualUserId, chatType: "private", userId: dualUserId, api }) as any
  );
  assert.deepEqual(dualShell, {
    shell: "kurs",
    context: "private",
    trackId: "k0_ch1",
    allowedTracks: ["k0_ch1", "k0_ch2"],
  });

  // Pauzadagi ORG0_D01 ni k0_ch1 guruhida resume qilib bo'lmasligi
  await handleResumeQuizCommand(makeCtx({ chatId: gCh1, chatType: "supergroup", userId: 1, api }) as any);

  // Bloklangan foydalanuvchi barcha tracklardan mahrum bo'ladi
  const blockedAllUser = 8103;
  api.memberships.set(`${gCh1}:${blockedAllUser}`, "member");
  api.memberships.set(`${gCh2}:${blockedAllUser}`, "member");
  api.memberships.set(`${gOrg}:${blockedAllUser}`, "member");
  await addKursParticipant({ userId: blockedAllUser, ism: "Blok", tracks: ["k0_ch1", "k0_ch2", "org_0"] });
  await updateKursParticipant(blockedAllUser, { bloklangan: true });
  const blkShell = await resolveTrackShell(
    makeCtx({ chatId: blockedAllUser, chatType: "private", userId: blockedAllUser, api }) as any
  );
  assert.deepEqual(blkShell, { shell: "yopiq", reason: "blocked" });
  console.log("  ✅ Shaxsiy chat ruxsatlari va bloklash ustunligi ishladi");

  // 5. Ko'p kursli menyu, inline query va QuizManager natija tavsiyasi
  console.log("\n5. Ko'p kursli menyu, callback <= 64 bayt, inline query va natija xabari...");
  // Dual user (k0_ch1, k0_ch2) /start bossa Track Picker ochiladi
  const ctxDualStart = makeCtx({ chatId: dualUserId, chatType: "private", userId: dualUserId, api });
  await handleStart(ctxDualStart as any);
  const trackBtns = ctxDualStart.replies[0].other?.reply_markup?.inline_keyboard?.flat() || [];
  assert.ok(trackBtns.some((b: any) => b.callback_data === "m:k:trk:k0_ch1"));
  assert.ok(trackBtns.some((b: any) => b.callback_data === "m:k:trk:k0_ch2"));
  assert.equal(trackBtns.some((b: any) => b.callback_data === "m:k:trk:org_0"), false);

  // Single-track group (gCh1) da masala + nazorat borligi uchun kategoriya menyusi ochiladi
  const ctxCh1Quiz = makeCtx({ chatId: gCh1, chatType: "supergroup", userId: 1, api });
  await handleQuizCommand(ctxCh1Quiz as any);
  const catBtns = ctxCh1Quiz.replies[0].other?.reply_markup?.inline_keyboard?.flat() || [];
  assert.ok(catBtns.some((b: any) => b.callback_data === "m:k:lst:k0_ch1:dars:0"));
  assert.ok(catBtns.some((b: any) => b.callback_data === "m:k:lst:k0_ch1:masala:0"));
  assert.ok(catBtns.some((b: any) => b.callback_data === "m:k:lst:k0_ch1:nazorat:0"));
  for (const b of catBtns) {
    assert.ok(Buffer.byteLength(b.callback_data, "utf8") <= 64);
  }

  // Callback orqali masala boshlash: m:k:lst -> m:k:itm (sahifa saqlanishi) -> m:k:run
  const ctxLstMasala = makeCtx({ chatId: dualUserId, chatType: "private", userId: dualUserId, callbackData: "m:k:lst:k0_ch1:masala:0", api });
  await handleMenuCallback(ctxLstMasala as any);
  const masalaBtn = ctxLstMasala.edits[0].other?.reply_markup?.inline_keyboard?.flat()[0];
  assert.equal(masalaBtn.callback_data, "m:k:itm:KURS_M01:0");

  const ctxItmMasala = makeCtx({ chatId: dualUserId, chatType: "private", userId: dualUserId, callbackData: "m:k:itm:KURS_M01:2", api });
  await handleMenuCallback(ctxItmMasala as any);
  const itmBtns = ctxItmMasala.edits[0].other?.reply_markup?.inline_keyboard?.flat() || [];
  assert.ok(itmBtns.some((b: any) => b.callback_data === "m:k:run:KURS_M01"));
  assert.ok(itmBtns.some((b: any) => b.callback_data === "m:k:lst:k0_ch1:masala:2"));

  // Nazorat testini shaxsiyda yakunlash (67% o'tish chegarasi + natija tugmalari m:k:list:new)
  await startQuizById(makeCtx({ chatId: dualUserId, chatType: "private", userId: dualUserId, api }) as any, "KURS_N01");
  const nSess = quizManager.getSession(dualUserId)!;
  nSess.participants.set(dualUserId, { userId: dualUserId, firstName: "Dual", score: 2, totalTimeMs: 3000, answersCount: 2 });
  const beforeFin = api.sentMessages.length;
  await quizManager.finishQuiz(dualUserId, api);
  const finMsg = api.sentMessages[beforeFin];
  assert.ok(finMsg.text.includes("Nazorat testidan muvaffaqiyatli"));
  assert.ok(finMsg.other?.reply_markup?.inline_keyboard?.flat().some((b: any) => b.callback_data === "m:k:list:new"));

  // Inline query: dualUser (k0_ch1, k0_ch2) org_0 ni ko'rmasligi shart!
  const iqDual = makeInlineCtx(dualUserId, "");
  await handleInlineQuery(iqDual as any);
  const iqIds = iqDual.getResults().map((r: any) => r.id);
  assert.ok(iqIds.includes("KURS_D01"));
  assert.ok(iqIds.includes("KURS_M01"));
  assert.ok(iqIds.includes("K02_D17"));
  assert.equal(iqIds.includes("ORG0_D01"), false);
  console.log("  ✅ Menyu, callbacklar, inline query va nazorat tavsiyasi ishladi");

  // 6. Bo'lim sozlamalari va Admin API (javob kalitlarisiz)
  console.log("\n6. Bo'lim sozlamalari va Admin API endpointlari...");
  const secret = "test_admin_secret_key_for_multi_course_12345";
  const token = createAdminSessionToken(ADMIN_GOOGLE_EMAIL, ADMIN_GOOGLE_EMAIL, secret);
  const config: EnvConfig = {
    BOT_TOKEN: "123456:ABC-DEF1234ghIkl-zyx57W2v1u123ew11",
    PORT: 0,
    NODE_ENV: "test",
    ADMIN_SESSION_SECRET: secret,
  };
  const app = express();
  app.use(express.json());
  app.use("/api", createAdminRouter(config, api as any));
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const port = (server.address() as any).port;
  const reqApi = async (method: string, urlPath: string, body?: any) => {
    const res = await fetch(`http://127.0.0.1:${port}${urlPath}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, data: await res.json() };
  };

  // k0_ch2 taymerini 35s ga va org_0 ni disabled qilish
  const patchTrackSettings = await reqApi("PATCH", "/api/admin/settings", {
    tracks: {
      k0_ch2: { questionTimeSeconds: 35, passThresholdPercent: 80 },
      org_0: { enabled: false },
    },
  });
  assert.equal(patchTrackSettings.status, 200);
  assert.equal(patchTrackSettings.data.settings.tracks.k0_ch2.questionTimeSeconds, 35);
  assert.equal(patchTrackSettings.data.settings.tracks.org_0.enabled, false);

  // Disabled track guruhida test ham, /quiz menyusi ham bloklanishi
  const ctxOrgDisabled = makeCtx({ chatId: gOrg, chatType: "supergroup", userId: 1, api });
  await startQuizById(ctxOrgDisabled as any, "ORG0_D01");
  assert.equal(quizManager.isQuizActive(gOrg), false);
  assert.ok(ctxOrgDisabled.replies[0].text.includes("vaqtincha yopiq"));

  const ctxOrgMenuDisabled = makeCtx({ chatId: gOrg, chatType: "supergroup", userId: 1, api });
  await handleQuizCommand(ctxOrgMenuDisabled as any);
  assert.ok(ctxOrgMenuDisabled.replies[0].text.includes("vaqtincha yopiq"));
  assert.equal(ctxOrgMenuDisabled.replies[0].other?.reply_markup?.inline_keyboard?.length, 0);

  const ctxOrgCbDisabled = makeCtx({ chatId: gOrg, chatType: "supergroup", userId: 1, callbackData: "m:k:trk:org_0", api });
  await handleMenuCallback(ctxOrgCbDisabled as any);
  assert.ok(ctxOrgCbDisabled.alerts[0]?.text?.includes("vaqtincha yopiq"));
  assert.equal(ctxOrgCbDisabled.alerts[0]?.show_alert, true);

  // k0_ch2 da 35 soniyalik taymer ishlatilishi
  await startQuizById(makeCtx({ chatId: gCh2, chatType: "supergroup", userId: 1, api }) as any, "K02_D17");
  assert.equal(quizManager.getSession(gCh2)?.quiz.questions[0].timeLimitSeconds, 35);
  await quizManager.stopQuiz(gCh2, api);

  // k0_ch1 vaqtincha yopiq bo'lsa, dualUser (k0_ch1 + k0_ch2) eski m:k:list tugmasidan k0_ch2 ga yo'naltirilishi kerak
  const disableCh1Res = await reqApi("PATCH", "/api/admin/settings", {
    tracks: { k0_ch1: { enabled: false } },
  });
  assert.equal(disableCh1Res.status, 200);
  const ctxFallbackList = makeCtx({
    chatId: dualUserId,
    chatType: "private",
    userId: dualUserId,
    callbackData: "m:k:list",
    api,
  });
  await handleMenuCallback(ctxFallbackList as any);
  assert.equal(ctxFallbackList.alerts.length, 0, "Boshqa ochiq kurs bo'lsa bloklovchi alert chiqmasligi kerak");
  assert.equal(ctxFallbackList.edits.length, 1);
  const fallbackMarkup = JSON.stringify(ctxFallbackList.edits[0].other?.reply_markup || {});
  assert.ok(fallbackMarkup.includes("K02_D17"), "Yo'naltirilgan menyuda ochiq k0_ch2 darsi chiqishi shart");

  const ctxFallbackPage = makeCtx({
    chatId: dualUserId,
    chatType: "private",
    userId: dualUserId,
    callbackData: "m:k:p:0",
    api,
  });
  await handleMenuCallback(ctxFallbackPage as any);
  assert.equal(ctxFallbackPage.alerts.length, 0);
  assert.ok(JSON.stringify(ctxFallbackPage.edits[0].other?.reply_markup || {}).includes("K02_D17"));

  const ctxFallbackDay = makeCtx({
    chatId: dualUserId,
    chatType: "private",
    userId: dualUserId,
    callbackData: "m:k:d:1",
    api,
  });
  await handleMenuCallback(ctxFallbackDay as any);
  assert.equal(ctxFallbackDay.alerts.length, 0);
  assert.ok(JSON.stringify(ctxFallbackDay.edits[0].other?.reply_markup || {}).includes("K02_D17"));

  await reqApi("PATCH", "/api/admin/settings", {
    tracks: { k0_ch1: { enabled: true } },
  });

  // GET /api/admin/kurs/tracks & darslar filter
  const tracksRes = await reqApi("GET", "/api/admin/kurs/tracks");
  assert.equal(tracksRes.status, 200);
  assert.equal(tracksRes.data.tracks.length, 3);
  assert.equal(tracksRes.data.tracks.find((t: any) => t.trackId === "k0_ch1").itemsCount, 3);

  const darslarOrgRes = await reqApi("GET", "/api/admin/kurs/darslar?trackId=org_0");
  assert.equal(darslarOrgRes.status, 200);
  assert.equal(darslarOrgRes.data.darslar.length, 1);
  assert.equal(darslarOrgRes.data.darslar[0].quizId, "ORG0_D01");

  // POST /api/admin/kurs/yuklash va maxfiylik tekshiruvi
  const uploadApiRes = await reqApi("POST", "/api/admin/kurs/yuklash", {
    trackId: "org_0",
    tur: "masala",
    dars: 1,
    nomi: "Alkanlardan masalalar (Sinov)",
    masalalar: makeSyntheticQuestions("org_m1", 3),
  });
  assert.equal(uploadApiRes.status, 200);
  assert.deepEqual(uploadApiRes.data.quizIds, ["ORG0_M01"]);
  const serialized = JSON.stringify([tracksRes.data, darslarOrgRes.data, uploadApiRes.data]);
  assert.equal(serialized.includes("javob"), false);
  assert.equal(serialized.includes("variantlar"), false);
  assert.equal(getKursTracksSummary().find((t) => t.trackId === "org_0")?.countsByType.masala, 1);

  const auditSnap = await mockDb.collection(FIRESTORE_COLLECTIONS.AUDIT_LOGS).get();
  assert.ok(auditSnap.docs.some((d: any) => d.data().action === "KURS_LESSONS_UPLOAD"));

  // GET /api/admin/groups?mode=kurs_k0_ch2 & trackCounts
  const groupsRes = await reqApi("GET", "/api/admin/groups?mode=kurs_k0_ch2");
  assert.equal(groupsRes.status, 200);
  assert.equal(groupsRes.data.groups.length, 1);
  assert.equal(groupsRes.data.modeCounts.trackCounts.org_0, 1);

  await new Promise<void>((resolve) => server.close(() => resolve()));
  clearKursDarslarForTest();
  resetShellStateForTest();
  resetBotSettingsState();
  resetFirestoreState();

  console.log("  ✅ Admin API tracks/yuklash/settings va maxfiylik tekshirildi");
  console.log("\n🎉 BARCHA 2-BOSQICH KO'P KURSLI TESTLAR 100% O'TDI!");
}

runMultiCourseTests().catch((err) => {
  console.error("❌ Ko'p kursli testda xatolik:", err);
  process.exit(1);
});
