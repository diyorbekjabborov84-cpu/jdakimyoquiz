import { NextRequest } from "next/server";
import { proxyRenderJson } from "../../../../../lib/renderProxy";

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ chatId: string }> }
) {
  const { chatId } = await context.params;
  return proxyRenderJson(
    req,
    `/api/admin/groups/${encodeURIComponent(chatId)}/access`,
    { method: "PATCH" }
  );
}
