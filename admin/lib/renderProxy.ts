import { NextRequest, NextResponse } from "next/server";
import {
  ADMIN_SESSION_COOKIE,
  ADMIN_SESSION_MAX_AGE_SECONDS,
  getRenderApiUrl,
} from "./auth";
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

  let body: string | undefined;
  if (method !== "GET" && options?.forwardBody !== false) {
    try {
      const parsedBody = await req.json();
      body = JSON.stringify(parsedBody);
    } catch {
      return NextResponse.json(
        {
          ok: false,
          error: "INVALID_JSON",
          message: "So'rov tanasi to'g'ri JSON formatida bo'lishi kerak.",
        },
        { status: 400 }
      );
    }
  }

  try {
    const renderUrl = getRenderApiUrl();
    const headers: Record<string, string> = {
      Authorization: `Bearer ${token}`,
    };

    if (body !== undefined) {
      headers["Content-Type"] = "application/json";
    }

    const response = await fetch(`${renderUrl}${targetPath}`, {
      method,
      headers,
      body,
      cache: "no-store",
      signal: AbortSignal.timeout(options?.timeoutMs ?? 15000),
    });

    if (response.status === 204) {
      return NextResponse.json({ ok: true }, { status: 200 });
    }

    const rawText = await response.text();
    try {
      const data = JSON.parse(rawText);
      return NextResponse.json(data, { status: response.status });
    } catch {
      return NextResponse.json(
        {
          ok: false,
          error: "INVALID_UPSTREAM_RESPONSE",
          message: "Render serveri kutilmagan javob qaytardi.",
        },
        { status: response.status >= 400 ? response.status : 502 }
      );
    }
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
        return NextResponse.json(
          {
            ok: false,
            error: "INVALID_UPSTREAM_RESPONSE",
            message: "Eksport javobini o'qib bo'lmadi.",
          },
          { status: response.status >= 400 ? response.status : 502 }
        );
      }
    }

    const arrayBuffer = await response.arrayBuffer();
    const headers = new Headers();
    headers.set("Content-Type", contentType);
    headers.set("Cache-Control", "no-store");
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

export async function proxyAdminAuthLogin(
  req: NextRequest,
  targetPath: string,
  timeoutMs = 20000
): Promise<NextResponse> {
  const originCheck = verifyMutationOrigin(req);
  if (!originCheck.valid) {
    return handleCsrfError();
  }

  let rawBody: string;
  try {
    rawBody = JSON.stringify(await req.json());
  } catch {
    return NextResponse.json(
      {
        ok: false,
        error: "INVALID_JSON",
        message: "So'rov tanasi to'g'ri JSON formatida bo'lishi kerak.",
      },
      { status: 400 }
    );
  }

  try {
    const renderUrl = getRenderApiUrl();
    const response = await fetch(`${renderUrl}${targetPath}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: rawBody,
      cache: "no-store",
      signal: AbortSignal.timeout(timeoutMs),
    });

    const rawText = await response.text();
    let data: any = null;
    try {
      data = JSON.parse(rawText);
    } catch {
      return NextResponse.json(
        {
          ok: false,
          error: "INVALID_UPSTREAM_RESPONSE",
          message: "Render serveri kutilmagan javob qaytardi.",
        },
        { status: response.status >= 400 ? response.status : 502 }
      );
    }

    if (!response.ok || !data?.ok || typeof data?.token !== "string" || !data.token) {
      const status = !response.ok ? response.status || 401 : 502;
      return NextResponse.json(
        data && typeof data === "object"
          ? data
          : { ok: false, error: "AUTH_FAILED", message: "Kirishda xatolik yuz berdi." },
        { status }
      );
    }

    const res = NextResponse.json({
      ok: true,
      user: data.user,
    });
    res.cookies.set({
      name: ADMIN_SESSION_COOKIE,
      value: data.token,
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      path: "/",
      maxAge: ADMIN_SESSION_MAX_AGE_SECONDS,
    });
    res.headers.set("Cache-Control", "no-store");
    return res;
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
