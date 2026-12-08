import { NextRequest } from "next/server";
import { proxyRenderRaw } from "../../../../lib/renderProxy";

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const params = new URLSearchParams();
  for (const key of ["trackId", "scope", "type", "chatId"]) {
    const val = searchParams.get(key);
    if (val !== null && val.trim()) {
      params.set(key, val.trim());
    }
  }
  const qs = params.toString();
  return proxyRenderRaw(req, `/api/admin/kurs/eksport${qs ? `?${qs}` : ""}`, 25000);
}
