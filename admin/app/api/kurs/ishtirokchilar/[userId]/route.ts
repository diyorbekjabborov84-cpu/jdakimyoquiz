import { NextRequest } from "next/server";
import { proxyRenderJson } from "../../../../../lib/renderProxy";

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ userId: string }> }
) {
  const { userId } = await context.params;
  return proxyRenderJson(req, `/api/admin/kurs/ishtirokchilar/${encodeURIComponent(userId)}`, {
    method: "PATCH",
  });
}

export async function DELETE(
  req: NextRequest,
  context: { params: Promise<{ userId: string }> }
) {
  const { userId } = await context.params;
  return proxyRenderJson(req, `/api/admin/kurs/ishtirokchilar/${encodeURIComponent(userId)}`, {
    method: "DELETE",
    forwardBody: false,
  });
}
