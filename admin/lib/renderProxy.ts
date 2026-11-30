import { NextRequest, NextResponse } from "next/server";
import { ADMIN_SESSION_COOKIE, getRenderApiUrl } from "./auth";
import { handleCsrfError, verifyMutationOrigin } from "./csrf";

export async function proxyRenderJson(
  req: NextRequest,
  targetPath: string,
  options?: {
    method?: "GET" | "POST" | "PATCH" | "DELETE";
    timeoutMs?: number;
    forwardBody?: boolean;
  }
): Promise<NextResponse> {
  const method = options?.method || (req.method as any) || "GET";
  if (method !== "GET") {
    const originCheck = verifyMutationOrigin(req);
    if (!originCheck.valid) {
      return handleCsrfError();
    }
  }

  const token = req.cookies.get(ADMIN_SESSION_COOKIE)?.value;
  if (!token) {
    return NextResponse.json({ ok: false, error: "UNAUTHORIZED" }, { status: 401 });
  }

  try {
    const renderUrl = getRenderApiUrl();
    const headers: Record<string, string> = {
      Authorization: `Bearer ${token}`,
    };

    let body: string | undefined;
    if (method !== "GET" && options?.forwardBody !== false) {
      const parsedBody = await req.json();
      body = JSON.stringify(parsedBody);
      headers["Content-Type"] = "application/json";
    }

    const response = await fetch(`${renderUrl}${targetPath}`, {
      method,
      headers,
      body,
      cache: "no-store",
      signal: AbortSignal.timeout(options?.timeoutMs ?? 15000),
    });

    const data = await response.json();
    return NextResponse.json(data, { status: response.status });
  } catch {
    return NextResponse.json(
      {
        ok: false,
        error: "RENDER_CONNECTION_ERROR",
        message: "Render serveri bilan bog'lanishda xatolik yuz berdi.",
      },
      { status: 502 }
    );
  }
}

export async function proxyRenderRaw(
  req: NextRequest,
  targetPath: string,
  timeoutMs = 20000
): Promise<NextResponse> {
  const token = req.cookies.get(ADMIN_SESSION_COOKIE)?.value;
  if (!token) {
    return NextResponse.json({ ok: false, error: "UNAUTHORIZED" }, { status: 401 });
  }

  try {
    const renderUrl = getRenderApiUrl();
    const response = await fetch(`${renderUrl}${targetPath}`, {
      headers: {
        Authorization: `Bearer ${token}`,
      },
      cache: "no-store",
      signal: AbortSignal.timeout(timeoutMs),
    });

    const contentType = response.headers.get("content-type") || "application/octet-stream";
    if (!response.ok || contentType.includes("application/json")) {
      const text = await response.text();
      try {
        return NextResponse.json(JSON.parse(text), { status: response.status });
      } catch {
        return new NextResponse(text, { status: response.status });
      }
    }

    const arrayBuffer = await response.arrayBuffer();
    const headers = new Headers();
    headers.set("Content-Type", contentType);
    const disposition = response.headers.get("content-disposition");
    if (disposition) {
      headers.set("Content-Disposition", disposition);
    }
    return new NextResponse(arrayBuffer, {
      status: response.status,
      headers,
    });
  } catch {
    return NextResponse.json(
      {
        ok: false,
        error: "RENDER_CONNECTION_ERROR",
        message: "Render serveri bilan bog'lanishda xatolik yuz berdi.",
      },
      { status: 502 }
    );
  }
}
