import { NextRequest } from "next/server";
import { proxyRenderJson } from "../../../../lib/renderProxy";

export async function GET(req: NextRequest) {
  return proxyRenderJson(req, "/api/admin/broadcast/history");
}
