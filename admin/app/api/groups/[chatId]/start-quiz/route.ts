import { NextRequest } from "next/server";
import { proxyRenderJson } from "../../../../../lib/renderProxy";

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ chatId: string }> }
) {
  const { chatId } = await context.params;
  return proxyRenderJson(
    req,
    `/api/admin/groups/${encodeURIComponent(chatId)}/start-quiz`,
    { method: "POST" }
  );
}
