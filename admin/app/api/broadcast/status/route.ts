import { NextRequest } from "next/server";
import { proxyRenderJson } from "../../../../lib/renderProxy";

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const jobId = searchParams.get("jobId");
  const targetPath = jobId
    ? `/api/admin/broadcast/status/${encodeURIComponent(jobId)}`
    : "/api/admin/broadcast/status";
  return proxyRenderJson(req, targetPath);
}
