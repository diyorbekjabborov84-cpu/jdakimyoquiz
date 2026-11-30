import { NextRequest } from "next/server";
import { proxyAdminAuthLogin } from "../../../../lib/renderProxy";

export async function POST(req: NextRequest) {
  return proxyAdminAuthLogin(req, "/api/auth/telegram", 15000);
}
