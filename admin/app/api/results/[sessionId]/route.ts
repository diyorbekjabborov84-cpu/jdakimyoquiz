import { NextRequest } from "next/server";
import { proxyRenderJson } from "../../../../lib/renderProxy";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ sessionId: string }> }
) {
  const { sessionId } = await context.params;
  return proxyRenderJson(req, `/api/admin/results/${encodeURIComponent(sessionId)}`);
}
