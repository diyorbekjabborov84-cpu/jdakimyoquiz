"use client";

import { useEffect, useState, useRef, useCallback } from "react";
import { useRouter } from "next/navigation";
import { IconFlask } from "@/components/Icons";
import {
  getGoogleIdToken,
  checkLoginSessionWithRetry,
  LOGOUT_SESSION_FLAG,
  DEFAULT_SESSION_RETRY_DELAYS_MS,
} from "@/lib/google-login";

export default function LoginPage() {
  const router = useRouter();
  const [loading, setLoading] = useState(false);
  const [sessionState, setSessionState] = useState<
    "checking" | "waking" | "unauthenticated" | "unavailable"
  >("checking");
  const [retryAttempt, setRetryAttempt] = useState(0);
  const [maxRetries, setMaxRetries] = useState(DEFAULT_SESSION_RETRY_DELAYS_MS.length);
  const [retryTrigger, setRetryTrigger] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const widgetContainerRef = useRef<HTMLDivElement>(null);
  const oneTapAttemptedRef = useRef(false);

  const handleOneTapCredential = async (credential: string) => {
    if (!credential || loading) return;
    setLoading(true);
    setError(null);
    try {
      const response = await fetch("/api/auth/google-onetap", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ credential }),
      });
      const data = await response.json().catch(() => null);
      if (!response.ok || !data?.ok) {
        throw new Error(data?.message || "Bu hisobga ruxsat yo'q");
      }
      try {
        sessionStorage.removeItem(LOGOUT_SESSION_FLAG);
      } catch {
        // ignore
      }
      router.replace("/");
    } catch (err: any) {
      setError(err?.message || "Bu hisobga ruxsat yo'q");
      setLoading(false);
    }
  };

  const handleGoogleAuth = async () => {
    if (loading) return;
    setLoading(true);
    setError(null);
    try {
      try {
        sessionStorage.removeItem(LOGOUT_SESSION_FLAG);
      } catch {
        // ignore
      }
      const idToken = await getGoogleIdToken();
      const response = await fetch("/api/auth/google", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ idToken }),
      });
      const data = await response.json().catch(() => null);
      if (!response.ok || !data?.ok) {
        throw new Error(data?.message || "Bu hisobga ruxsat yo'q");
      }
      router.replace("/");
    } catch (err: any) {
      if (
        err.code === "auth/popup-closed-by-user" ||
        err.code === "auth/cancelled-popup-request"
      ) {
        setError(null);
      } else if (err.code === "auth/popup-blocked") {
        setError("Brauzerda ochiluvchi oynaga ruxsat bering va qayta urinib ko‘ring.");
      } else if (err.message === "GOOGLE_NOT_CONFIGURED") {
        setError("Google orqali kirish hali sozlanmagan.");
      } else {
        setError(
          err.code
            ? "Google orqali kirishda xatolik yuz berdi. Qayta urinib ko‘ring."
            : err.message
        );
      }
    } finally {
      setLoading(false);
    }
  };

  const botUsername = process.env.NEXT_PUBLIC_BOT_USERNAME || "jdakimyoquizbot";

  const handleTelegramAuth = async (user: any) => {
    setLoading(true);
    setError(null);

    try {
      try {
        sessionStorage.removeItem(LOGOUT_SESSION_FLAG);
      } catch {
        // ignore
      }
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(user),
      });

      const data = await res.json().catch(() => null);

      if (!res.ok || !data?.ok) {
        let msg = "Kirishda xatolik yuz berdi.";
        if (data?.error === "UNAUTHORIZED_ADMIN") {
          msg =
            "⛔ Ushbu Telegram hisobi admin panelga kirish huquqiga ega emas. Faqat belgilangan loyiha administratori kirishi mumkin.";
        } else if (data?.error === "ADMIN_NOT_CONFIGURED") {
          msg =
            "⚠️ Serverda ADMIN_TELEGRAM_ID hali sozlanmagan. Tizim xavfsizlik talabiga binoan yopiq holatda (fail-closed).";
        } else if (data?.error === "EXPIRED_AUTH" || data?.error === "INVALID_HASH") {
          msg = "❌ Telegram autentifikatsiyasi tekshiruvdan o'tmadi yoki eskirgan.";
        } else if (data?.message) {
          msg = data.message;
        }
        setError(msg);
        setLoading(false);
        return;
      }

      router.replace("/");
    } catch {
      setError("Tarmoq yoki server bilan bog'lanishda xatolik yuz berdi.");
      setLoading(false);
    }
  };

  const handleManualRetry = useCallback(() => {
    setSessionState("checking");
    setRetryAttempt(0);
    setRetryTrigger((prev) => prev + 1);
  }, []);

  useEffect(() => {
    let active = true;

    const initSessionAndOneTap = async () => {
      setSessionState("checking");
      const checkRes = await checkLoginSessionWithRetry(
        fetch,
        (p) => router.replace(p),
        {
          shouldAbort: () => !active,
          onWakingChange: (waking, attempt, max) => {
            if (!active) return;
            setMaxRetries(max);
            if (waking) {
              setSessionState("waking");
              setRetryAttempt(attempt);
            }
          },
        }
      );

      if (!active || checkRes.redirected) return;

      if (checkRes.status === "unavailable") {
        setSessionState("unavailable");
        return;
      }

      // Faqat 401 (unauthenticated) bo'lganda login formasi va One Tap faollashadi
      setSessionState("unauthenticated");

      if (!checkRes.shouldStartOneTap) {
        try {
          (window as any).google?.accounts?.id?.disableAutoSelect?.();
        } catch {
          // ignore
        }
        return;
      }

      if (oneTapAttemptedRef.current) return;
      oneTapAttemptedRef.current = true;

      try {
        const cfgRes = await fetch("/api/auth/google/config", { cache: "no-store" });
        if (!cfgRes.ok) return;
        const cfg = await cfgRes.json();
        const clientId = typeof cfg?.googleClientId === "string" ? cfg.googleClientId.trim() : "";
        if (!clientId || !active) return;

        const startOneTap = () => {
          if (!active) return;
          const gsi = (window as any).google?.accounts?.id;
          if (!gsi) return;
          gsi.initialize({
            client_id: clientId,
            callback: (resp: { credential?: string }) => {
              if (resp?.credential) {
                void handleOneTapCredential(resp.credential);
              }
            },
            auto_select: true,
            use_fedcm_for_prompt: true,
            cancel_on_tap_outside: false,
          });
          gsi.prompt();
        };

        if ((window as any).google?.accounts?.id) {
          startOneTap();
        } else {
          const existingScript = document.querySelector(
            'script[src="https://accounts.google.com/gsi/client"]'
          ) as HTMLScriptElement | null;
          if (existingScript) {
            existingScript.addEventListener("load", startOneTap, { once: true });
          } else {
            const gsiScript = document.createElement("script");
            gsiScript.src = "https://accounts.google.com/gsi/client";
            gsiScript.async = true;
            gsiScript.defer = true;
            gsiScript.onload = startOneTap;
            document.head.appendChild(gsiScript);
          }
        }
      } catch {
        // One Tap ixtiyoriy; zaxira tugmalar ishlayveradi
      }
    };

    void initSessionAndOneTap();

    return () => {
      active = false;
    };
  }, [router, retryTrigger]);

  useEffect(() => {
    if (sessionState !== "unauthenticated") return;

    (window as any).onTelegramAuth = (user: any) => {
      handleTelegramAuth(user);
    };

    if (widgetContainerRef.current) {
      widgetContainerRef.current.innerHTML = "";
      const script = document.createElement("script");
      script.src = "https://telegram.org/js/telegram-widget.js?22";
      script.setAttribute("data-telegram-login", botUsername);
      script.setAttribute("data-size", "large");
      script.setAttribute("data-radius", "8");
      script.setAttribute("data-onauth", "onTelegramAuth(user)");
      script.async = true;
      widgetContainerRef.current.appendChild(script);
    }

    return () => {
      delete (window as any).onTelegramAuth;
    };
  }, [botUsername, sessionState]);

  const isSessionPending = sessionState === "checking" || sessionState === "waking";

  return (
    <div className="login-screen">
      <div className="login-card">
        <div className="login-header">
          <div className="login-logo">
            <IconFlask size={26} />
          </div>
          <h1>JDA Kimyo Quiz</h1>
          <p>Yagona admin boshqaruv markazi</p>
        </div>

        {error && <div className="alert alert-danger">{error}</div>}

        {sessionState === "waking" && (
          <div className="alert alert-info" style={{ marginBottom: "1rem" }}>
            <div style={{ fontWeight: 600 }}>⏳ Server uyg&apos;onmoqda, biroz kuting…</div>
            <div style={{ fontSize: "0.78rem", marginTop: "4px" }}>
              Render serveri sovuq holatdan ishga tushmoqda. Mavjud sessiyangiz tekshirilmoqda ({retryAttempt}/{maxRetries})…
            </div>
          </div>
        )}

        {sessionState === "unavailable" && (
          <div className="alert alert-danger" style={{ marginBottom: "1rem" }}>
            <div style={{ fontWeight: 600 }}>⚠️ Server hali javob bermadi</div>
            <div style={{ fontSize: "0.78rem", marginTop: "4px", marginBottom: "0.75rem" }}>
              Server uyg&apos;onishi uzoqroq davom etdi. Sessiya cookie&apos;si o&apos;chirilmadi.
            </div>
            <button
              type="button"
              onClick={handleManualRetry}
              className="btn btn-primary"
              style={{ width: "100%", padding: "0.5rem 1rem", fontSize: "0.85rem" }}
            >
              🔄 Qayta urinish
            </button>
          </div>
        )}

        <div style={{ textAlign: "center", marginBottom: "1rem" }}>
          <p style={{ fontSize: "0.85rem", color: "var(--text-secondary)" }}>
            {isSessionPending
              ? "Mavjud sessiya tekshirilmoqda..."
              : "Google yoki Telegram akkauntingiz orqali kiring."}
          </p>
        </div>

        {sessionState === "unauthenticated" && (
          <>
            <button
              type="button"
              className="btn btn-primary"
              disabled={loading}
              onClick={handleGoogleAuth}
              style={{
                width: "100%",
                marginBottom: "1.25rem",
                padding: "0.85rem 1.25rem",
                fontSize: "0.95rem",
                fontWeight: 600,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                gap: "0.6rem",
                cursor: loading ? "wait" : "pointer",
                background: "linear-gradient(135deg, #4f46e5, #6366f1)",
                boxShadow: "0 6px 16px rgba(79, 70, 229, 0.28)",
                border: "none",
                borderRadius: "10px",
                color: "#ffffff",
              }}
            >
              <span>
                {loading ? "Kirish tekshirilmoqda…" : "Google orqali kirish"}
              </span>
            </button>
            <div className="widget-container" ref={widgetContainerRef}>
              {loading ? (
                <p style={{ color: "var(--text-secondary)", fontSize: "0.875rem" }}>
                  ⏳ Autentifikatsiya tekshirilmoqda...
                </p>
              ) : (
                <p style={{ color: "var(--text-muted)", fontSize: "0.8rem" }}>
                  Telegram Login vidjeti yuklanmoqda...
                </p>
              )}
            </div>
          </>
        )}

        <div className="alert alert-info" style={{ marginTop: "1.5rem", fontSize: "0.775rem" }}>
          Faqat loyiha administratorining akkauntlariga ruxsat beriladi.
        </div>
      </div>
    </div>
  );
}
