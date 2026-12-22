import assert from "node:assert";
import {
  ok1Quiz,
  ok2Quiz,
  ok3Quiz,
  ok4Quiz,
  ok5Quiz,
  ok6Quiz,
  allOkQuizzes,
} from "../src/quiz/okQuestions.js";
import { getQuizById, allQuizzes } from "../src/quiz/questions.js";
import { QuizManager, prepareSessionQuiz, TelegramApiSender } from "../src/quiz/quizManager.js";
import { JsonFileSessionStorage } from "../src/quiz/sessionStorage.js";

async function runOkTests() {
  console.log("==================================================================");
  console.log("🧪 OK1–OK6 (ORGANIK KIMYO — 6×50 = 300 TA UMUMIY TEST) TESTLARI");
  console.log("==================================================================");

  const okQuizzes = [ok1Quiz, ok2Quiz, ok3Quiz, ok4Quiz, ok5Quiz, ok6Quiz];
  assert.strictEqual(allOkQuizzes.length, 6, "Jami 6 ta OK quizi bo'lishi shart");

  // 1. Registratsiya va aliaslar
  console.log("\n1. OK1–OK6 quizlari konfiguratsiyasi va registratsiyasi...");
  let totalQuestions = 0;
  okQuizzes.forEach((quiz, idx) => {
    const n = idx + 1;
    assert.strictEqual(quiz.id, `OK${n}`);
    assert.strictEqual(quiz.bolim, "organik");
    assert.strictEqual(quiz.groupOnly, true);
    assert.strictEqual(quiz.shuffle, true);
    assert.strictEqual(quiz.trackId, undefined, "Umumiy testlarda trackId bo'lmasligi shart");
    assert.strictEqual(quiz.questions.length, 50, `OK${n} aynan 50 ta savoldan iborat bo'lishi shart`);
    assert.ok(allQuizzes.some((q) => q.id === `OK${n}`), `OK${n} allQuizzes ichida bo'lishi shart`);

    for (const lookup of [`OK${n}`, `ok${n}`, `ok_${n}`, `ok-${n}`, `quiz_OK${n}`, `start_ok${n}`]) {
      const found = getQuizById(lookup);
      assert.ok(found && found.id === `OK${n}`, `getQuizById('${lookup}') OK${n} ni qaytarmadi`);
    }
    totalQuestions += quiz.questions.length;
  });
  assert.strictEqual(totalQuestions, 300, "Jami savollar soni aynan 300 ta bo'lishi shart");
  console.log(`  ✅ Barcha 6 ta quiz (OK1–OK6) ro'yxatga olindi, jami ${totalQuestions} ta savol`);

  // 2. Telegram Poll cheklovlari va variantlar unikalligi
  console.log("\n2. Telegram Poll cheklovlari, izohlar va variantlar unikalligi...");
  const seenIds = new Set<string>();
  for (const quiz of okQuizzes) {
    for (const q of quiz.questions) {
      assert.ok(!seenIds.has(q.id), `Takroriy savol ID: ${q.id}`);
      seenIds.add(q.id);
      assert.ok(q.question.length > 0 && q.question.length <= 290, `Savol uzunligi chegaradan oshdi: ${q.id}`);
      assert.strictEqual(q.options.length, 4, `4 ta variant bo'lishi kerak: ${q.id}`);
      assert.strictEqual(new Set(q.options).size, 4, `Variantlar unikal bo'lishi kerak: ${q.id}`);
      for (const opt of q.options) {
        assert.ok(opt.length > 0 && opt.length <= 100, `Variant 100 belgidan oshdi (${q.id}): ${opt}`);
      }
      assert.ok(
        Number.isInteger(q.correctOptionId) && q.correctOptionId >= 0 && q.correctOptionId < 4,
        `Noto'g'ri correctOptionId: ${q.id}`
      );
      assert.ok(q.explanation && q.explanation.length <= 200, `Izoh 200 belgidan oshdi: ${q.id}`);
      assert.strictEqual(q.timeLimitSeconds, 20, `Vaqt 20s bo'lishi kerak: ${q.id}`);
    }
  }
  console.log("  ✅ Barcha 300 ta savol Telegram Poll cheklovlariga (<=290 / <=100 / <=200 / 20s) mos");

  // 3. Aralashtirish (shuffle) to'g'ri javob matnini saqlashi
  console.log("\n3. Dinamik aralashtirishda to'g'ri javob matni saqlanishi...");
  for (const quiz of okQuizzes) {
    const expectedMap = new Map(quiz.questions.map((q) => [q.id, q.options[q.correctOptionId]]));
    const prepared = prepareSessionQuiz(quiz);
    assert.strictEqual(prepared.questions.length, 50);
    for (const q of prepared.questions) {
      assert.strictEqual(
        q.options[q.correctOptionId],
        expectedMap.get(q.id),
        `Aralashtirishda to'g'ri javob o'zgardi: ${q.id}`
      );
    }
  }
  console.log("  ✅ Barcha 6 ta quizda dinamik aralashtirish to'g'ri javob matnini saqlaydi");

  // 4. QuizManager OK1 sessiyasi va 20s poll yuborilishi
  console.log("\n4. QuizManager OK1 sessiyasi va Telegram poll yuborilishi...");
  const sentMessages: string[] = [];
  const sentPolls: Array<{ question: string; options: string[]; openPeriod?: number }> = [];
  const mockApi: TelegramApiSender = {
    async sendMessage(_chatId, text) {
      sentMessages.push(text);
      return { message_id: 100 + sentMessages.length };
    },
    async sendPoll(_chatId, question, options, extra) {
      sentPolls.push({ question, options, openPeriod: extra?.open_period });
      return { message_id: 200 + sentPolls.length, poll: { id: `ok_poll_${sentPolls.length}` } };
    },
    async stopPoll() {
      return {};
    },
  };

  const storage = new JsonFileSessionStorage();
  const manager = new QuizManager(storage);
  const chatId = -100998833;
  const startRes = await manager.startQuiz(chatId, ok1Quiz, mockApi);
  assert.strictEqual(startRes.success, true);
  assert.ok(sentMessages[0].includes("Organik kimyo: Alkanlar (OK1)"));
  assert.ok(sentMessages[0].includes("50 ta"));

  const session = manager.getSession(chatId);
  assert.ok(session);
  if (session.timer) clearTimeout(session.timer);
  await (manager as any).sendNextQuestion(chatId, mockApi);
  assert.strictEqual(sentPolls.length, 1);
  assert.strictEqual(sentPolls[0].openPeriod, 20);
  assert.ok(sentPolls[0].question.startsWith("[1/50] "));

  await manager.stopQuiz(chatId, mockApi);
  console.log("  ✅ OK1 quizi muvaffaqiyatli boshlandi va [1/50] 20s poll yuborildi");

  console.log("\n==================================================================");
  console.log("🎉 BARCHA OK1–OK6 TESTLARI (4/4) 100% MUVAFFAQIYATLI O'TDI!");
  console.log("==================================================================");
}

runOkTests().catch((err) => {
  console.error("❌ OK1–OK6 testlarida xatolik:", err);
  process.exit(1);
});
