import { NextRequest } from "next/server";
import { proxyRenderJson } from "../../../../../lib/renderProxy";

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ userId: string }> }
) {
  const { userId } = await context.params;
  return proxyRenderJson(
    req,
    `/api/admin/users/${encodeURIComponent(userId)}/message`,
    { method: "POST" }
  );
}
