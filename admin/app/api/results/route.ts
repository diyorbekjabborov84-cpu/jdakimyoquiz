import { NextRequest } from "next/server";
import { proxyRenderJson } from "../../../lib/renderProxy";

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const params = new URLSearchParams();
  for (const key of ["quizId", "chatId", "userId", "scope", "trackId", "limit"]) {
    const val = searchParams.get(key);
    if (val !== null && val.trim()) {
      params.set(key, val.trim());
    }
  }
  const qs = params.toString();
  return proxyRenderJson(req, `/api/admin/results${qs ? `?${qs}` : ""}`);
}
