import { NextRequest } from "next/server";
import { proxyRenderJson } from "../../../lib/renderProxy";

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const limit = searchParams.get("limit") || "50";
  return proxyRenderJson(req, `/api/admin/audit-logs?limit=${encodeURIComponent(limit)}`);
}
