import assert from "node:assert/strict";
import { handleHelp } from "../src/bot/handlers/help.js";
import { handleMenuCallback } from "../src/bot/handlers/menu.js";
import { startQuizById } from "../src/bot/handlers/quiz.js";
import { handleStart } from "../src/bot/handlers/start.js";
import { handleMyStatsCommand } from "../src/bot/handlers/stats.js";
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
import { QuizManager, TelegramApiSender } from "../src/quiz/quizManager.js";
import { FirestoreSessionStorage } from "../src/quiz/sessionStorage.js";
import { resetBotSettingsState } from "../src/settings/botSettings.js";
import {
  addKursParticipant,
  resetShellStateForTest,
  setGroupShellMode,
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
    if (limitCount !== undefined) items = items.slice(0, limitCount);
    return items;
  };

  const makeQuery = (
    colMap: Map<string, any>,
    filters: Array<{ field: string; op: string; val: any }> = [],
    sorts: Array<{ field: string; dir: "asc" | "desc" }> = []
  ): any => ({
    where: (field: string, op: string, val: any) =>
      makeQuery(colMap, [...filters, { field, op, val }], [...sorts]),
    orderBy: (field = "__name__", dir: "asc" | "desc" = "asc") =>
      makeQuery(colMap, [...filters], [...sorts, { field, dir }]),
    select: () => makeQuery(colMap, [...filters], [...sorts]),
    limit: (n: number) => ({
      async get() {
        const docs = executeQuery(colMap, filters, sorts, n);
        return { empty: docs.length === 0, docs };
      },
    }),
    async get() {
      const docs = executeQuery(colMap, filters, sorts);
      return { empty: docs.length === 0, docs };
    },
  });

  const makeDocRef = (colMap: Map<string, any>, docId: string) => ({
    id: docId,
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
      const res = await fn(tx);
      for (const op of ops) await op();
      return res;
    },
    collection: (name: string) => {
      const colMap = getCol(name);
      return {
        ...makeQuery(colMap),
        add: async (data: any) => {
          const id = `auto_${colMap.size + 1}`;
          colMap.set(id, clone(data));
          return { id };
        },
        doc: (docId: string) => makeDocRef(colMap, docId),
      };
    },
  };
}

class MockApi implements TelegramApiSender {
  public sentMessages: Array<{ chatId: number | string; text: string; other?: any }> = [];
  private seq = 1;
  async getChatMember() {
    return { status: "left", user: { id: 0 } };
  }
  async sendPoll() {
    const id = this.seq++;
    return { message_id: id, poll: { id: `st_poll_${id}` } };
  }
  async stopPoll() {
    return { is_closed: true };
  }
  async sendMessage(chatId: number | string, text: string, other?: any) {
    this.sentMessages.push({ chatId, text, other });
    return { message_id: this.seq++, text };
  }
}

function makeCtx(opts: {
  chatId: number;
  chatType: "private" | "group" | "supergroup";
  userId: number;
  firstName?: string;
  callbackData?: string;
  callbackMsgText?: string;
  match?: string;
  text?: string;
  api: MockApi;
}) {
  const replies: Array<{ text: string; other?: any }> = [];
  const edits: Array<{ text: string; other?: any }> = [];
  const alerts: Array<{ text?: string; show_alert?: boolean }> = [];
  return {
    chat: { id: opts.chatId, type: opts.chatType, title: "Sinov Chat" },
    from: { id: opts.userId, first_name: opts.firstName || "O‘quvchi" },
    me: { id: 999999, username: "jdakimyoquizbot" },
    match: opts.match,
    message: opts.text ? { text: opts.text } : undefined,
    callbackQuery: opts.callbackData
      ? {
          data: opts.callbackData,
          message: opts.callbackMsgText ? { text: opts.callbackMsgText } : undefined,
        }
      : undefined,
    api: opts.api,
    reply: async (text: string, other?: any) => {
      replies.push({ text, other });
      return { message_id: replies.length };
    },
    editMessageText: async (text: string, other?: any) => {
      edits.push({ text, other });
      return { message_id: edits.length };
    },
    answerCallbackQuery: async (payload?: any) => {
      if (payload) alerts.push(payload);
    },
    replies,
    edits,
    alerts,
  };
}

function makeQuestions(prefix: string, count = 4) {
  return Array.from({ length: count }, (_, i) => ({
    id: `${prefix}_q${i + 1}`,
    savol: `${prefix} sintetik savol #${i + 1}?`,
    variantlar: { A: "1", B: "2", C: "3", D: "4" },
    javob: "B",
    yechim: `Sintetik izoh #${i + 1}`,
  }));
}

function assertCallbackSizes(payload: { reply_markup?: { inline_keyboard?: any[][] } }) {
  const btns = payload.reply_markup?.inline_keyboard?.flat() || [];
  for (const b of btns) {
    if (b.callback_data) {
      assert.ok(
        Buffer.byteLength(b.callback_data, "utf8") <= 64,
        `Callback > 64 bayt: ${b.callback_data}`
      );
    }
  }
}

async function runTests() {
  console.log("=== 4-Bosqich: Telegram «📊 Mening natijalarim» Statistika Testlari ===\n");

  const mockDb = createMockFirestore();
  setCustomFirestoreDb(mockDb as any);
  clearKursDarslarForTest();
  resetShellStateForTest();
  resetBotSettingsState();

  // 1. Kurs modullari va foydalanuvchilarni tayyorlash
  await uploadKursBankToFirestore(
    {
      darslar: [
        { dars: 1, mavzu: "Atom tuzilishi (Sinov)", testlar: makeQuestions("s_k1d1", 4) },
        { dars: 2, mavzu: "Davriy qonun (Sinov)", testlar: makeQuestions("s_k1d2", 4) },
      ],
    },
    { trackId: "k0_ch1", tur: "dars" }
  );
  await uploadKursBankToFirestore(
    {
      dars: 1,
      nomi: "Stexiometriya masalalari (Sinov)",
      masalalar: makeQuestions("s_k1m1", 4),
    },
    { trackId: "k0_ch1", tur: "masala" }
  );
  await uploadKursBankToFirestore(
    {
      dars: 1,
      nomi: "Alkanlar kirish (Sinov)",
      savollar: makeQuestions("s_org1", 4),
    },
    { trackId: "org_0", tur: "dars" }
  );
  await loadKursDarslarFromFirestore();

  const studentId = 7101;
  const blockedId = 7102;
  const outsiderId = 7103;
  const kursGroupChat = -1009991;
  await setGroupShellMode(kursGroupChat, "kurs_k0_ch1");
  await addKursParticipant({ userId: studentId, ism: "Sarvar", tracks: ["k0_ch1", "org_0"] });
  await addKursParticipant({ userId: blockedId, ism: "Blok Talaba", tracks: ["k0_ch1"] });
  await updateKursParticipant(blockedId, { bloklangan: true });

  // 2. Shaxsiy va guruh test natijalarini saqlash hamda tugma preservatsiyasi
  console.log("1. Shaxsiy/guruh urinishlar va quiz yakuni tugmasi...");
  const api = new MockApi();
  const qm = new QuizManager(new FirestoreSessionStorage());

  // KURS_D01 Shaxsiyda: 4/4 (100% - o'tgan)
  await qm.startQuiz(
    studentId,
    (await loadKursQuiz("KURS_D01")),
    api
  );
  qm.getSession(studentId)!.participants.set(studentId, {
    userId: studentId,
    firstName: "Sarvar",
    score: 4,
    totalTimeMs: 11000,
    answersCount: 4,
  });
  const msgIdx1 = api.sentMessages.length;
  await qm.finishQuiz(studentId, api);
  const finPriv = api.sentMessages[msgIdx1];
  const finBtns = finPriv.other?.reply_markup?.inline_keyboard?.flat() || [];
  assert.ok(finBtns.some((b: any) => b.callback_data === "m:k:list:new"));
  assert.ok(finBtns.some((b: any) => b.callback_data === "m:s:home:new"));

  // Guruhda KURS_D01: 1/4 (25% - o'tilmagan) -> guruh xabarida shaxsiy stats tugmasi bo'lmasligi kerak!
  await qm.startQuiz(kursGroupChat, await loadKursQuiz("KURS_D01"), api);
  qm.getSession(kursGroupChat)!.participants.set(studentId, {
    userId: studentId,
    firstName: "Sarvar",
    score: 1,
    totalTimeMs: 22000,
    answersCount: 4,
  });
  const msgIdxGrp = api.sentMessages.length;
  await qm.finishQuiz(kursGroupChat, api);
  const finGrpBtns = api.sentMessages[msgIdxGrp].other?.reply_markup?.inline_keyboard?.flat() || [];
  assert.equal(finGrpBtns.some((b: any) => b.callback_data === "m:s:home:new"), false);

  // Shaxsiyda KURS_D02: 2/4 (50% - sust mavzu!)
  await qm.startQuiz(studentId, await loadKursQuiz("KURS_D02"), api);
  qm.getSession(studentId)!.participants.set(studentId, {
    userId: studentId,
    firstName: "Sarvar",
    score: 2,
    totalTimeMs: 16000,
    answersCount: 4,
  });
  await qm.finishQuiz(studentId, api);

  // Shaxsiyda ORG0_D01: 3/4 (75% - o'tgan!)
  await qm.startQuiz(studentId, await loadKursQuiz("ORG0_D01"), api);
  qm.getSession(studentId)!.participants.set(studentId, {
    userId: studentId,
    firstName: "Sarvar",
    score: 3,
    totalTimeMs: 14000,
    answersCount: 4,
  });
  await qm.finishQuiz(studentId, api);
  console.log("  ✅ Yakuniy tugma va shaxsiy/guruh urinishlar yozildi");

  // 3. /start, /start natijalar, /help va /natijalar kirish nuqtalari
  console.log("\n2. /start, /help va /natijalar buyruqlarini tekshirish...");
  const ctxStart = makeCtx({ chatId: studentId, chatType: "private", userId: studentId, firstName: "Sarvar", api });
  await handleStart(ctxStart as any);
  const startBtns = ctxStart.replies[0].other?.reply_markup?.inline_keyboard?.flat() || [];
  assert.ok(startBtns.some((b: any) => b.callback_data === "m:s:home"));

  const ctxDeepLink = makeCtx({
    chatId: studentId,
    chatType: "private",
    userId: studentId,
    firstName: "Sarvar",
    match: "natijalar",
    text: "/start natijalar",
    api,
  });
  await handleStart(ctxDeepLink as any);
  assert.ok(ctxDeepLink.replies[0].text.includes("Mening natijalarim"));

  const ctxHelp = makeCtx({ chatId: studentId, chatType: "private", userId: studentId, api });
  await handleHelp(ctxHelp as any);
  assert.ok(ctxHelp.replies[0].text.includes("/natijalar"));

  const ctxHomeCmd = makeCtx({ chatId: studentId, chatType: "private", userId: studentId, firstName: "Sarvar", api });
  await handleMyStatsCommand(ctxHomeCmd as any);
  const homeReply = ctxHomeCmd.replies[0];
  assert.ok(homeReply.text.includes("Shaxsiy chat:"));
  assert.ok(homeReply.text.includes("3 ta urinish"));
  assert.ok(homeReply.text.includes("Guruhlar:"));
  assert.ok(homeReply.text.includes("1 ta urinish"));
  assert.ok(homeReply.text.includes("Sust mavzular"));
  assertCallbackSizes(homeReply.other);

  // Yakunlandi! xabaridagi m:s:home:new bosilganda eski natijani edit qilmasdan yangi xabar ochishi kerak
  const ctxPreserve = makeCtx({
    chatId: studentId,
    chatType: "private",
    userId: studentId,
    callbackData: "m:s:home:new",
    callbackMsgText: finPriv.text,
    api,
  });
  await handleMenuCallback(ctxPreserve as any);
  assert.equal(ctxPreserve.edits.length, 0);
  assert.equal(ctxPreserve.replies.length, 1);
  assert.ok(ctxPreserve.replies[0].text.includes("Mening natijalarim"));

  // Guruhda /natijalar bosilganda shaxsiy ma'lumotlarni guruhga chiqarmasligi va deep-link berishi
  const ctxGroupCmd = makeCtx({ chatId: kursGroupChat, chatType: "supergroup", userId: studentId, api });
  await handleMyStatsCommand(ctxGroupCmd as any);
  assert.equal(ctxGroupCmd.replies[0].text.includes("Sarvar"), false);
  const grpDeepUrl = ctxGroupCmd.replies[0].other?.reply_markup?.inline_keyboard?.[0]?.[0]?.url;
  assert.equal(grpDeepUrl, "https://t.me/jdakimyoquizbot?start=natijalar");
  console.log("  ✅ Kirish nuqtalari va natija xabari preservatsiyasi ishladi");

  // 4. Muhit filtrlari (Shaxsiy vs Guruh), Modullar matritsasi, Sust mavzular va Tarix
  console.log("\n3. Shaxsiy/Guruh ko'rinishlari, Modullar, Sust mavzular va Tarix...");
  const ctxScpPriv = makeCtx({ chatId: studentId, chatType: "private", userId: studentId, callbackData: "m:s:scp:private:all", api });
  await handleMenuCallback(ctxScpPriv as any);
  assert.ok(ctxScpPriv.edits[0].text.includes("Shaxsiy chat statistikasi"));
  assert.ok(ctxScpPriv.edits[0].text.includes("3 ta"));
  assertCallbackSizes(ctxScpPriv.edits[0].other);

  const ctxScpGrp = makeCtx({ chatId: studentId, chatType: "private", userId: studentId, callbackData: "m:s:scp:group:all", api });
  await handleMenuCallback(ctxScpGrp as any);
  assert.ok(ctxScpGrp.edits[0].text.includes("Guruhlar statistikasi"));
  assert.ok(ctxScpGrp.edits[0].text.includes("1 ta"));
  assert.ok(ctxScpGrp.edits[0].text.includes("25%"));

  const ctxTrk = makeCtx({ chatId: studentId, chatType: "private", userId: studentId, callbackData: "m:s:trk:k0_ch1:all:0", api });
  await handleMenuCallback(ctxTrk as any);
  assert.ok(ctxTrk.edits[0].text.includes("👤 100% | 👥 25%"));
  assert.ok(ctxTrk.edits[0].text.includes("50%")); // 2-dars sust
  assert.ok(ctxTrk.edits[0].text.includes("yechilmagan")); // masala yechilmagan
  const trkBtns = ctxTrk.edits[0].other?.reply_markup?.inline_keyboard?.flat() || [];
  assert.ok(trkBtns.some((b: any) => b.callback_data === "m:k:itm:KURS_D02:0"));
  assertCallbackSizes(ctxTrk.edits[0].other);

  const ctxWeak = makeCtx({ chatId: studentId, chatType: "private", userId: studentId, callbackData: "m:s:weak:all", api });
  await handleMenuCallback(ctxWeak as any);
  assert.ok(ctxWeak.edits[0].text.includes("Davriy qonun"));
  assert.ok(ctxWeak.edits[0].text.includes("50%"));
  assert.equal(ctxWeak.edits[0].text.includes("Alkanlar kirish"), false); // 75% o'tgan test sustga tushmaydi
  const weakBtns = ctxWeak.edits[0].other?.reply_markup?.inline_keyboard?.flat() || [];
  assert.ok(weakBtns.some((b: any) => b.callback_data === "m:k:itm:KURS_D02:0"));
  assertCallbackSizes(ctxWeak.edits[0].other);

  const ctxHistPriv = makeCtx({ chatId: studentId, chatType: "private", userId: studentId, callbackData: "m:s:hist:private:0", api });
  await handleMenuCallback(ctxHistPriv as any);
  assert.ok(ctxHistPriv.edits[0].text.includes("(3 ta)"));
  assert.equal(ctxHistPriv.edits[0].text.includes("25%"), false); // guruh urinishi shaxsiy tarixda yo'q
  assertCallbackSizes(ctxHistPriv.edits[0].other);

  // Qayta boshlash flow: sust mavzular ichidan KURS_D02 tugmasini bosib boshlash card ochish
  const ctxItm = makeCtx({ chatId: studentId, chatType: "private", userId: studentId, callbackData: "m:k:itm:KURS_D02:0", api });
  await handleMenuCallback(ctxItm as any);
  const confirmBtns = ctxItm.edits[0].other?.reply_markup?.inline_keyboard?.flat() || [];
  assert.ok(confirmBtns.some((b: any) => b.callback_data === "m:k:run:KURS_D02"));
  console.log("  ✅ Barcha statistika bo'limlari va qayta yechish tugmalari to'g'ri ishladi");

  // 5. Xavfsizlik va izolatsiya tekshiruvlari
  console.log("\n4. Ruxsat va xavfsizlik tekshiruvlari...");
  const ctxOutsider = makeCtx({ chatId: outsiderId, chatType: "private", userId: outsiderId, api });
  await handleMyStatsCommand(ctxOutsider as any);
  assert.ok(ctxOutsider.replies[0].text.includes("faqat «Kimyo 0 dan» kursi ishtirokchilari"));

  const ctxBlocked = makeCtx({ chatId: blockedId, chatType: "private", userId: blockedId, callbackData: "m:s:home", api });
  await handleMenuCallback(ctxBlocked as any);
  assert.equal(ctxBlocked.edits.length, 0);
  assert.ok(
    ctxBlocked.alerts[0]?.text?.includes("ishtirokchilari uchun ishlaydi")
  );

  // Ruxsat berilmagan trackId (k0_ch2) callback orqali berilsa ham k0_ch2 ma'lumotlari ochilmaydi
  const ctxUnauthorizedTrack = makeCtx({
    chatId: studentId,
    chatType: "private",
    userId: studentId,
    callbackData: "m:s:trk:k0_ch2:all:0",
    api,
  });
  await handleMenuCallback(ctxUnauthorizedTrack as any);
  assert.equal(ctxUnauthorizedTrack.edits[0].text.includes("2-chorak"), false);
  assert.ok(ctxUnauthorizedTrack.edits[0].text.includes("Kimyo 0 dan"));

  // Guruhda m:s:... callback rad etilishi
  const ctxGrpCb = makeCtx({
    chatId: kursGroupChat,
    chatType: "supergroup",
    userId: studentId,
    callbackData: "m:s:home",
    api,
  });
  await handleMenuCallback(ctxGrpCb as any);
  assert.ok(ctxGrpCb.alerts[0]?.text?.includes("shaxsiy chatda"));

  // Start quiz by id smoke (startQuizById should still reject unauthorized track for studentId)
  const ctxTryK02 = makeCtx({ chatId: studentId, chatType: "private", userId: studentId, api });
  await startQuizById(ctxTryK02 as any, "K02_D17");
  assert.equal(ctxTryK02.replies.length, 1);

  // 5. Bo'sh holat (0 urinish) va vaqtincha yopiq kurs filtri + 50+ urinish limiti
  const freshUser = 7199;
  await addKursParticipant({ userId: freshUser, ism: "Yangi Talaba", tracks: ["k0_ch1", "org_0"] });
  const ctxFresh = makeCtx({ chatId: freshUser, chatType: "private", userId: freshUser, api });
  await handleMyStatsCommand(ctxFresh as any);
  assert.ok(ctxFresh.replies[0].text.includes("yechilgan testlar tarixi yo‘q"));
  assert.equal(ctxFresh.replies[0].text.includes("NaN"), false);

  // org_0 o'chirilganda m:s:trk:org_0 yopiq trackka kirmasligi shart
  const { updateBotSettings } = await import("../src/settings/botSettings.js");
  await updateBotSettings({ tracks: { org_0: { enabled: false } } });
  const ctxDisabledTrackStats = makeCtx({
    chatId: studentId,
    chatType: "private",
    userId: studentId,
    callbackData: "m:s:trk:org_0:all:0",
    api,
  });
  await handleMenuCallback(ctxDisabledTrackStats as any);
  assert.equal(ctxDisabledTrackStats.edits[0].text.includes("Organik kimyo"), false);
  assert.ok(ctxDisabledTrackStats.edits[0].text.includes("Kimyo 0 dan"));

  // 55 ta urinish bo'lganda ham (avvalgi 50 limitdan oshganda) tarix va track kesimi to'liq sanashi
  for (let idx = 0; idx < 55; idx++) {
    await mockDb.collection(FIRESTORE_COLLECTIONS.RESULTS).doc(`bulk_55_${idx}_${freshUser}`).set({
      sessionId: `bulk_sess_${idx}`,
      quizId: "KURS_D01",
      quizTitle: "1-dars. Atom tuzilishi (Sinov)",
      chatId: freshUser,
      scope: "private",
      trackId: "k0_ch1",
      tur: "dars",
      darsNumber: 1,
      userId: freshUser,
      firstName: "Yangi Talaba",
      score: 4,
      totalQuestions: 4,
      percentage: 100,
      passed: true,
      totalTimeMs: 8000,
      answersCount: 4,
      createdAt: new Date(Date.now() - idx * 60_000).toISOString(),
    });
  }
  const ctxBulkHist = makeCtx({
    chatId: freshUser,
    chatType: "private",
    userId: freshUser,
    callbackData: "m:s:hist:private:0",
    api,
  });
  await handleMenuCallback(ctxBulkHist as any);
  assert.ok(ctxBulkHist.edits[0].text.includes("(55 ta)"));

  // 6. Kross-bosqich: admin passThresholdPercent sozlamasi oddiy darsga ta'sir qilishi, custom nazorat esa saqlanishi
  await uploadKursBankToFirestore(
    {
      dars: 1,
      nomi: "1-nazorat (Custom 60%)",
      otish_chegarasi_foiz: 60,
      savollar: makeQuestions("s_k1n1", 4),
    },
    { trackId: "k0_ch1", tur: "nazorat" }
  );
  await loadKursDarslarFromFirestore();
  await updateBotSettings({ tracks: { k0_ch1: { passThresholdPercent: 90 }, org_0: { enabled: true } } });

  const { quizManager: globalQm } = await import("../src/quiz/quizManager.js");
  await startQuizById(makeCtx({ chatId: freshUser, chatType: "private", userId: freshUser, api }) as any, "KURS_D01");
  assert.equal(globalQm.getSession(freshUser)?.quiz.passThresholdPercent, 90);
  await globalQm.stopQuiz(freshUser, api);

  await startQuizById(makeCtx({ chatId: freshUser, chatType: "private", userId: freshUser, api }) as any, "KURS_N01");
  assert.equal(globalQm.getSession(freshUser)?.quiz.passThresholdPercent, 60);
  await globalQm.stopQuiz(freshUser, api);

  // Disabled track pauzadagi sessiyani /resume orqali ham davom ettirmasligi shart
  const { handleResumeQuizCommand } = await import("../src/bot/handlers/quiz.js");
  await startQuizById(makeCtx({ chatId: freshUser, chatType: "private", userId: freshUser, api }) as any, "ORG0_D01");
  const pauseTarget = globalQm.getSession(freshUser)!;
  clearTimeout(pauseTarget.timer!);
  pauseTarget.timer = null;
  pauseTarget.status = "paused";
  await updateBotSettings({ tracks: { org_0: { enabled: false } } });
  const ctxBlockedResume = makeCtx({ chatId: freshUser, chatType: "private", userId: freshUser, api });
  await handleResumeQuizCommand(ctxBlockedResume as any);
  assert.ok(ctxBlockedResume.replies[0]?.text?.includes("vaqtincha yopiq"));
  await globalQm.stopQuiz(freshUser, api);

  clearKursDarslarForTest();
  resetShellStateForTest();
  resetBotSettingsState();
  resetFirestoreState();

  console.log("  ✅ Xavfsizlik, bloklash va bo'lim izolatsiyasi 100% tasdiqlandi");
  console.log("\n🎉 BARCHA 4-BOSQICH TALABA STATISTIKASI TESTLARI O'TDI!");
}

async function loadKursQuiz(quizId: string) {
  const { getKursQuizById } = await import("../src/kurs/kursRepository.js");
  const q = getKursQuizById(quizId);
  if (!q) throw new Error(`Kurs quiz topilmadi: ${quizId}`);
  return q;
}

runTests().catch((err) => {
  console.error("❌ 4-bosqich testida xatolik:", err);
  process.exit(1);
});
