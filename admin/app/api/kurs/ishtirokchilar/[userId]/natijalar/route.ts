import { NextRequest } from "next/server";
import { proxyRenderJson } from "../../../../../../lib/renderProxy";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ userId: string }> }
) {
  const { userId } = await context.params;
  const { searchParams } = new URL(req.url);
  const params = new URLSearchParams();
  for (const key of ["scope", "trackId", "attemptsLimit"]) {
    const val = searchParams.get(key);
    if (val !== null && val.trim()) {
      params.set(key, val.trim());
    }
  }
  const qs = params.toString();
  return proxyRenderJson(
    req,
    `/api/admin/kurs/ishtirokchilar/${encodeURIComponent(userId)}/natijalar${qs ? `?${qs}` : ""}`
  );
}
