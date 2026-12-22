import { NextRequest } from "next/server";
import { proxyRenderJson } from "../../../../lib/renderProxy";

export const maxDuration = 60;

export async function POST(req: NextRequest) {
  return proxyRenderJson(req, "/api/admin/kurs/nudge", {
    method: "POST",
    timeoutMs: 55000,
  });
}
