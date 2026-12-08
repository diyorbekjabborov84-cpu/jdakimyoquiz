import { Context } from "grammy";
import {
  resolveTrackShell,
  replyGroupDisabledOnce,
  replyPrivateNotParticipant,
} from "../../shell/shell.js";
import { getKursTrackMeta } from "../../kurs/kursCatalog.js";
import { getBotSettings, getTrackEffectiveSettings } from "../../settings/botSettings.js";

/**
 * /help buyrug'i uchun handler — qobiqqa mos qo'llanmani qaytaradi
 */
export async function handleHelp(ctx: Context): Promise<void> {
  if (ctx.chat?.type) {
    const shell = await resolveTrackShell(ctx);
    if (shell.shell === "yopiq") {
      if (shell.reason === "group_disabled") {
        await replyGroupDisabledOnce(ctx);
      } else {
        await replyPrivateNotParticipant(ctx, shell.reason);
      }
      return;
    }

    if (shell.shell === "kurs") {
      const settings = await getBotSettings();
      const trackMeta = getKursTrackMeta(shell.trackId);
      const trackCfg = getTrackEffectiveSettings(settings, shell.trackId);
      const courseLabel =
        shell.allowedTracks.length > 1
          ? shell.allowedTracks.map((id) => getKursTrackMeta(id).shortTitle).join(", ")
          : shell.trackId === "k0_ch1"
          ? "«Kimyo 0 dan» kursi"
          : `«${trackMeta.title}»`;

      const publicVipNote =
        ctx.chat?.type === "private" && shell.hasPublicPrivateAccess
          ? `\n4. Sizda maxsus shaxsiy ruxsat faol: «🧪 Ommaviy testlar» bo‘limidagi barcha umumiy testlarni ham shaxsiyda yecha olasiz.`
          : "";

      await ctx.reply(
        `📖 <b>Qo'llanma (${courseLabel}):</b>\n\n` +
          `<b>Asosiy buyruqlar:</b>\n` +
          `/start yoki /menu — Kurs darslari va mashqlar menyusi\n` +
          `/natijalar — Shaxsiy va guruh natijalaringiz statistikasi\n` +
          `/reyting — Guruhdagi Top-10 peshqadamlar jadvali\n` +
          `/resume — To'xtagan (pauzadagi) testni davom ettirish\n` +
          `/stop — Faol testni to'xtatish\n` +
          `/help — Ushbu yordam oynasini ko'rsatish\n\n` +
          `<b>Qoidalar:</b>\n` +
          `1. Har bir testda savollar va variantlar tasodifiy aralashtiriladi.\n` +
          `2. Har bir savolga ${trackCfg.questionTimeSeconds} soniya vaqt beriladi (shaxsiy chatda javob berishingiz bilan keyingisiga o‘tadi).\n` +
          `3. Shaxsiy chatda menyudagi ✅ (${trackCfg.passThresholdPercent}%+), 🟡 (<${trackCfg.passThresholdPercent}%) va ⬜ belgilari o‘zlashtirishingizni ko‘rsatadi.` +
          publicVipNote,
        { parse_mode: "HTML" }
      );
      return;
    }

    if (ctx.chat?.type === "private" && shell.hasPublicPrivateAccess) {
      await ctx.reply(
        `📖 <b>Shaxsiy foydalanish qo‘llanmasi (Maxsus ruxsat):</b>\n\n` +
          `<b>Asosiy buyruqlar:</b>\n` +
          `/start yoki /menu — Barcha ommaviy testlar katalogini ochish\n` +
          `/quiz_KOD — Test kodini yozib darhol boshlash\n` +
          `/resume — To‘xtagan testni davom ettirish\n` +
          `/stop — Faol testni to‘xtatish\n` +
          `/help — Ushbu qo‘llanma\n\n` +
          `<b>Imkoniyatlar:</b>\n` +
          `1. Barcha ochiq ommaviy fan va bo‘lim testlarini yakka tartibda yechishingiz mumkin.\n` +
          `2. Shaxsiy chatda javob berishingiz bilan keyingi savolga o‘tadi.\n` +
          `3. Yopiq kurs darslari alohida himoyalangan (kurs ishtirokchilari uchun).`,
        { parse_mode: "HTML" }
      );
      return;
    }
  }

  await ctx.reply(
    `📖 <b>Qo'llanma va Buyruqlar:</b>\n\n` +
      `<b>Asosiy buyruqlar:</b>\n` +
      `/start yoki /menu — Bot menyusini ochish\n` +
      `/quiz — @jdaquizkod kanalidan test kodlarini olish\n` +
      `/reyting — Shu guruhdagi Top-10 peshqadamlar jadvali\n` +
      `/resume — To'xtagan (pauzadagi) quizni davom ettirish\n` +
      `/stop — Faol quizni majburiy to'xtatish (faqat guruh adminlari)\n` +
      `/help — Ushbu yordam oynasini ko'rsatish\n\n` +
      `<b>Qoidalar:</b>\n` +
      `1. Botni guruhingizga qo'shing va unga <b>Admin</b> huquqini bering.\n` +
      `2. @jdaquizkod kanalidan test kodini oling va guruhda <code>/quiz_KOD</code> orqali testni boshlang.\n` +
      `3. Guruh a'zolari o'z vaqtida (20 soniya ichida) javob berishlari kerak.\n` +
      `4. Ketma-ket 3 ta savolga hech kim javob bermasa, quiz vaqtincha to'xtatiladi (Aqlli pauza).\n` +
      `5. Yakunda eng ko'p to'g'ri va eng tez javob bergan ishtirokchilar reytingi e'lon qilinadi!`,
    { parse_mode: "HTML" }
  );
}
