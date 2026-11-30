import { Context } from "grammy";

export interface MenuMessagePayload {
  text: string;
  reply_markup: {
    inline_keyboard: Array<Array<{ text: string; callback_data: string }>>;
  };
}

export async function editOrReplyMenu(
  ctx: Context,
  payload: {
    text: string;
    reply_markup: { inline_keyboard: Array<Array<Record<string, any>>> };
  }
): Promise<void> {
  if (typeof (ctx as any).editMessageText === "function") {
    try {
      await ctx.editMessageText(payload.text, {
        parse_mode: "HTML",
        reply_markup: payload.reply_markup as any,
      });
      await ctx.answerCallbackQuery().catch(() => {});
      return;
    } catch (err: any) {
      const desc = String(err?.description || err?.message || "");
      if (desc.includes("message is not modified")) {
        await ctx.answerCallbackQuery().catch(() => {});
        return;
      }
      // Mock yoki tahrirlab bo'lmaydigan xabarlarda yangi reply yuboriladi
    }
  }

  await ctx.answerCallbackQuery().catch(() => {});
  await ctx.reply(payload.text, {
    parse_mode: "HTML",
    reply_markup: payload.reply_markup as any,
  });
}

export function shouldPreservePreviousMessage(ctx: Context, data: string): boolean {
  if (data.endsWith(":new")) return true;
  const cbMsg = ctx.callbackQuery?.message as any;
  const msgText = String(cbMsg?.text || cbMsg?.caption || "");
  return (
    msgText.includes("yakunlandi!") ||
    msgText.includes("boshlandi!") ||
    msgText.includes("guruhga qo‘shildi!")
  );
}
