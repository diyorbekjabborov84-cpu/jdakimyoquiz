import { NextRequest } from "next/server";
import { proxyRenderJson } from "../../../../../lib/renderProxy";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ quizId: string }> }
) {
  const { quizId } = await context.params;
  return proxyRenderJson(
    req,
    `/api/admin/kurs/darslar/${encodeURIComponent(quizId)}`,
    { method: "GET" }
  );
}

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ quizId: string }> }
) {
  const { quizId } = await context.params;
  return proxyRenderJson(
    req,
    `/api/admin/kurs/darslar/${encodeURIComponent(quizId)}`,
    { method: "PATCH" }
  );
}
