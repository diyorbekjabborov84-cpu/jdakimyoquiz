"use client";

import { useEffect, useState } from "react";
import { IconFlask, IconX } from "./Icons";

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

const DISMISS_KEY = "jda_pwa_install_dismissed_at";
const DISMISS_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export default function PwaManager() {
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [showIosGuide, setShowIosGuide] = useState(false);
  const [dismissed, setDismissed] = useState(true);
  const [installing, setInstalling] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined") return;

    // 1. Service Worker ro'yxatdan o'tkazish
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("/sw.js").catch(() => {});
    }

    // Agar allaqachon o'rnatilgan (standalone) rejimda ochilgan bo'lsa, banner ko'rsatmaymiz
    const isStandalone =
      window.matchMedia?.("(display-mode: standalone)").matches ||
      (window.navigator as any).standalone === true;
    if (isStandalone) return;

    // Foydalanuvchi yaqinda yopgan bo'lsa bezovta qilmaymiz
    try {
      const ts = Number(localStorage.getItem(DISMISS_KEY) || "0");
      if (ts > 0 && Date.now() - ts < DISMISS_TTL_MS) {
        return;
      }
    } catch {
      // ignore
    }

    setDismissed(false);

    // 2. Android / Chrome / Edge install hodisasi
    const onBeforeInstall = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e as BeforeInstallPromptEvent);
    };
    const onInstalled = () => {
      setDeferredPrompt(null);
      setShowIosGuide(false);
      setDismissed(true);
    };

    window.addEventListener("beforeinstallprompt", onBeforeInstall);
    window.addEventListener("appinstalled", onInstalled);

    // 3. iPhone / iPad Safari aniqlash
    const ua = window.navigator.userAgent || "";
    const isIos = /iPhone|iPad|iPod/i.test(ua);
    const isSafari = /Safari/i.test(ua) && !/CriOS|FxiOS|EdgiOS/i.test(ua);
    if (isIos && isSafari) {
      setShowIosGuide(true);
    }

    return () => {
      window.removeEventListener("beforeinstallprompt", onBeforeInstall);
      window.removeEventListener("appinstalled", onInstalled);
    };
  }, []);

  const handleDismiss = () => {
    setDismissed(true);
    try {
      localStorage.setItem(DISMISS_KEY, String(Date.now()));
    } catch {
      // ignore
    }
  };

  const handleInstallClick = async () => {
    if (!deferredPrompt) return;
    setInstalling(true);
    try {
      await deferredPrompt.prompt();
      const choice = await deferredPrompt.userChoice;
      if (choice.outcome === "accepted") {
        setDeferredPrompt(null);
        setDismissed(true);
      }
    } catch {
      // ignore
    } finally {
      setInstalling(false);
    }
  };

  if (dismissed || (!deferredPrompt && !showIosGuide)) {
    return null;
  }

  return (
    <div className="pwa-install-banner" role="region" aria-label="Ilovani o'rnatish">
      <div className="pwa-banner-icon">
        <IconFlask size={18} />
      </div>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontWeight: 700, fontSize: "0.84rem", color: "var(--text-primary)" }}>
          JDA Admin ilovasini o‘rnating
        </div>
        <div style={{ fontSize: "0.74rem", color: "var(--text-secondary)", lineHeight: 1.35 }}>
          {deferredPrompt
            ? "Bosh ekrandan 1 bosishda, parolsiz tezkor kirish"
            : "Pastdagi Ulashish (↑) tugmasi → «Bosh ekranga qo‘shish» ni bosing"}
        </div>
      </div>
      {deferredPrompt && (
        <button
          type="button"
          className="btn btn-primary"
          disabled={installing}
          onClick={() => void handleInstallClick()}
          style={{ padding: "0.4rem 0.78rem", fontSize: "0.78rem" }}
        >
          {installing ? "..." : "O‘rnatish"}
        </button>
      )}
      <button
        type="button"
        className="toast-close"
        onClick={handleDismiss}
        aria-label="Yopish"
      >
        <IconX size={16} />
      </button>
    </div>
  );
}
