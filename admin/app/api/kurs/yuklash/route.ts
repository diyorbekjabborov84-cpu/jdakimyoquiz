import { NextRequest } from "next/server";
import { proxyRenderJson } from "../../../../lib/renderProxy";

export async function POST(req: NextRequest) {
  return proxyRenderJson(req, "/api/admin/kurs/yuklash", {
    method: "POST",
    timeoutMs: 30000,
  });
}
