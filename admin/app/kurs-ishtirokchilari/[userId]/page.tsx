"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import Sidebar from "@/components/Sidebar";
import Header from "@/components/Header";
import StatCard from "@/components/StatCard";
import SessionWarmupBanner from "@/components/SessionWarmupBanner";
import { useAdminSession } from "@/lib/useAdminSession";
import {
  KURS_TRACKS_UI,
  KursContentType,
  KursTrackId,
  ResultScope,
  ResultTrackId,
  getContentTypeUiMeta,
  getTrackUiMeta,
} from "@/lib/kursMeta";

interface ScopeAggregateStats {
  attempts: number;
  uniqueQuizzes: number;
  avgPercentage: number;
  bestPercentage: number;
  passedCount: number;
  passRate: number;
}

interface ScopeSnap {
  attempts: number;
  bestScore: number;
  bestPercentage: number;
  lastScore: number;
  lastTotalQuestions: number;
  lastPercentage: number;
  passed: boolean;
  lastSolvedAt: string;
}

interface TrackSummaryRow {
  trackId: KursTrackId;
  title: string;
  shortTitle: string;
  totalActiveModules: number;
  solvedPrivateCount: number;
  solvedGroupCount: number;
  solvedAnyCount: number;
  passedCount: number;
  avgPrivatePercentage: number;
  avgGroupPercentage: number;
  completionPercent: number;
}

interface ModuleMatrixRow {
  quizId: string;
  trackId: KursTrackId;
  tur: KursContentType;
  darsNumber: number;
  mavzu: string;
  testlarSoni: number;
  private: ScopeSnap | null;
  group: ScopeSnap | null;
}

interface AttemptRow {
  sessionId: string;
  quizId: string;
  quizTitle: string;
  trackId: ResultTrackId;
  tur: KursContentType | null;
  darsNumber: number | null;
  scope: ResultScope;
  chatId: number;
  score: number;
  totalQuestions: number;
  percentage: number;
  totalTimeSeconds: number;
  answersCount: number;
  passed: boolean;
  createdAt: string;
}

interface StudentProfileResponse {
  ok: boolean;
  error?: string;
  message?: string;
  user: {
    userId: number;
    firstName: string;
    username: string | null;
    ism: string;
    tracks: KursTrackId[];
    bloklangan: boolean;
    lastActivityAt: string | null;
    lastPrivateAt: string | null;
    lastGroupAt: string | null;
  };
  summary: {
    overall: ScopeAggregateStats;
    private: ScopeAggregateStats;
    group: ScopeAggregateStats;
  };
  trackSummaries: TrackSummaryRow[];
  moduleMatrix: ModuleMatrixRow[];
  recentAttempts: AttemptRow[];
}

function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return String(iso);
  return parsed.toLocaleString("uz-UZ", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatDuration(sec: number): string {
  const safe = Math.max(0, Math.round(Number(sec) || 0));
  if (safe < 60) return `${safe}s`;
  const mins = Math.floor(safe / 60);
  const rem = safe % 60;
  return rem > 0 ? `${mins}m ${rem}s` : `${mins}m`;
}

function getPercentColor(pct: number): string {
  if (pct >= 70) return "#34d399";
  if (pct >= 50) return "#fbbf24";
  return "#f87171";
}

function renderScopeCell(snap: ScopeSnap | null, totalQuestions: number, dimmed: boolean) {
  if (!snap) {
    return (
      <span style={{ color: "var(--text-secondary)", fontSize: "0.82rem", opacity: dimmed ? 0.45 : 0.85 }}>
        — Yechilmagan
      </span>
    );
  }

  return (
    <div style={{ opacity: dimmed ? 0.45 : 1, display: "flex", flexDirection: "column", gap: "3px" }}>
      <div style={{ display: "flex", alignItems: "center", gap: "0.45rem", flexWrap: "wrap" }}>
        <span style={{ fontWeight: 700, color: getPercentColor(snap.bestPercentage) }}>
          {snap.bestPercentage}%
        </span>
        <span style={{ fontSize: "0.78rem", color: "var(--text-secondary)" }}>
          ({snap.bestScore}/{totalQuestions})
        </span>
        <span
          className={snap.passed ? "badge badge-success" : "badge badge-warning"}
          style={{ fontSize: "0.7rem", textTransform: "none" }}
        >
          {snap.passed ? "✅ O'tdi" : "⏳ Jarayonda"}
        </span>
      </div>
      <div style={{ fontSize: "0.75rem", color: "var(--text-secondary)" }}>
        Oxirgi: {snap.lastPercentage}% ({snap.lastScore}/{snap.lastTotalQuestions}) • {snap.attempts} ta urinish
      </div>
      <div style={{ fontSize: "0.72rem", color: "var(--text-muted)" }}>
        {formatDateTime(snap.lastSolvedAt)}
      </div>
    </div>
  );
}

export default function StudentProgressPage() {
  const params = useParams();
  const router = useRouter();
  const rawUserId = Array.isArray(params?.userId) ? params.userId[0] : params?.userId;
  const userId = String(rawUserId || "").trim();

  const { adminUser, sessionState, isReady, retryAttempt, maxRetries, retrySession } = useAdminSession();
  const [sidebarOpen, setSidebarOpen] = useState(false);

  const [scope, setScope] = useState<"all" | ResultScope>("all");
  const [trackId, setTrackId] = useState<"all" | ResultTrackId>("all");

  const [data, setData] = useState<StudentProfileResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const seqRef = useRef<number>(0);

  const fetchProfile = useCallback(async () => {
    if (!userId) {
      setError("Ishtirokchi ID si ko'rsatilmagan.");
      setLoading(false);
      return;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const reqSeq = ++seqRef.current;

    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({
        scope,
        trackId,
        attemptsLimit: "100",
      });
      const res = await fetch(
        `/api/kurs/ishtirokchilar/${encodeURIComponent(userId)}/natijalar?${qs.toString()}`,
        { cache: "no-store", signal: controller.signal }
      );
      if (reqSeq !== seqRef.current) return;

      if (res.status === 401) {
        router.push("/login");
        return;
      }
      const json = (await res.json().catch(() => null)) as StudentProfileResponse | null;
      if (reqSeq !== seqRef.current) return;

      if (!res.ok || !json?.ok) {
        setError(
          res.status === 404
            ? "Bunday ID li kurs ishtirokchisi topilmadi."
            : json?.message || json?.error || "Ishtirokchi natijalarini yuklab bo'lmadi."
        );
        return;
      }
      setData(json);
    } catch (err: any) {
      if (err?.name === "AbortError") return;
      if (reqSeq === seqRef.current) {
        setError("Server bilan aloqa o'rnatib bo'lmadi.");
      }
    } finally {
      if (reqSeq === seqRef.current) {
        setLoading(false);
      }
    }
  }, [userId, scope, trackId, router]);

  useEffect(() => {
    if (!isReady) return;
    void fetchProfile();
    return () => {
      abortRef.current?.abort();
    };
  }, [isReady, fetchProfile]);

  const user = data?.user;
  const summary = data?.summary;
  const trackSummaries = data?.trackSummaries || [];
  const moduleMatrix = data?.moduleMatrix || [];
  const recentAttempts = data?.recentAttempts || [];

  return (
    <div className="app-layout">
      <Sidebar isOpen={sidebarOpen} onClose={() => setSidebarOpen(false)} />

      <div className="main-content">
        <Header
          title={user ? `Ishtirokchi: ${user.ism || user.firstName}` : "Ishtirokchi profili"}
          adminUser={adminUser}
          onMenuToggle={() => setSidebarOpen((p) => !p)}
        />

        <main className="page-container">
          <SessionWarmupBanner
            sessionState={sessionState}
            retryAttempt={retryAttempt}
            maxRetries={maxRetries}
            onRetry={retrySession}
          />

          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              gap: "0.75rem",
              flexWrap: "wrap",
              marginBottom: "1.25rem",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: "0.6rem", flexWrap: "wrap" }}>
              <Link href="/kurs-ishtirokchilari" className="btn btn-outline">
                ← Ishtirokchilarga qaytish
              </Link>
              {user && (
                <Link
                  href={`/results?userId=${encodeURIComponent(String(user.userId))}`}
                  className="btn btn-outline"
                  style={{ borderColor: "rgba(59, 130, 246, 0.45)", color: "#60a5fa" }}
                >
                  📊 Natijalarda ko&apos;rish
                </Link>
              )}
            </div>

            <button
              type="button"
              onClick={() => void fetchProfile()}
              disabled={loading}
              className="btn btn-primary"
            >
              {loading ? "⏳ Yuklanmoqda..." : "🔄 Yangilash"}
            </button>
          </div>

          {error && (
            <div className="alert alert-danger" style={{ marginBottom: "1.25rem" }}>
              {error}
            </div>
          )}

          {!data && loading && (
            <div className="content-card" style={{ textAlign: "center", padding: "3rem 1rem" }}>
              <div style={{ fontSize: "1rem", color: "var(--text-secondary)" }}>
                ⏳ Ishtirokchi ma&apos;lumotlari yuklanmoqda...
              </div>
            </div>
          )}

          {data && user && summary && (
            <>
              {/* Talaba profili */}
              <div className="content-card" style={{ padding: "1.25rem" }}>
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "flex-start",
                    gap: "1rem",
                    flexWrap: "wrap",
                  }}
                >
                  <div>
                    <div style={{ display: "flex", alignItems: "center", gap: "0.65rem", flexWrap: "wrap" }}>
                      <h2 style={{ margin: 0, fontSize: "1.35rem", fontWeight: 700 }}>
                        {user.ism || user.firstName}
                      </h2>
                      <span
                        className={user.bloklangan ? "badge badge-danger" : "badge badge-success"}
                        style={{ textTransform: "none" }}
                      >
                        {user.bloklangan ? "🚫 Bloklangan" : "✅ Faol"}
                      </span>
                    </div>

                    <div
                      style={{
                        marginTop: "0.45rem",
                        fontSize: "0.86rem",
                        color: "var(--text-secondary)",
                        display: "flex",
                        gap: "1rem",
                        flexWrap: "wrap",
                      }}
                    >
                      <span>Telegram: {user.firstName || "—"}</span>
                      <span>{user.username ? `@${user.username}` : "Username yo'q"}</span>
                      <span>
                        ID: <code style={{ color: "var(--text-primary)" }}>{user.userId}</code>
                      </span>
                    </div>

                    <div style={{ marginTop: "0.75rem", display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
                      {user.tracks.length === 0 ? (
                        <span style={{ fontSize: "0.8rem", color: "var(--text-muted)" }}>
                          Biriktirilgan yo&apos;nalish yo&apos;q
                        </span>
                      ) : (
                        user.tracks.map((tid) => {
                          const meta = getTrackUiMeta(tid);
                          return (
                            <span
                              key={tid}
                              style={{
                                fontSize: "0.78rem",
                                padding: "3px 10px",
                                borderRadius: "999px",
                                border: `1px solid ${meta.badgeColor}55`,
                                background: `${meta.badgeColor}18`,
                                color: meta.badgeColor,
                                fontWeight: 600,
                              }}
                            >
                              {meta.icon} {meta.title}
                            </span>
                          );
                        })
                      )}
                    </div>
                  </div>

                  <div
                    style={{
                      display: "grid",
                      gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))",
                      gap: "0.75rem",
                      minWidth: "min(280px, 100%)",
                    }}
                  >
                    <div
                      style={{
                        padding: "0.65rem 0.85rem",
                        borderRadius: "var(--radius-sm)",
                        background: "var(--bg-primary)",
                        border: "1px solid var(--border-color)",
                      }}
                    >
                      <div style={{ fontSize: "0.72rem", color: "var(--text-secondary)" }}>
                        Oxirgi umumiy faollik
                      </div>
                      <div style={{ fontSize: "0.84rem", fontWeight: 600, marginTop: "2px" }}>
                        {formatDateTime(user.lastActivityAt)}
                      </div>
                    </div>
                    <div
                      style={{
                        padding: "0.65rem 0.85rem",
                        borderRadius: "var(--radius-sm)",
                        background: "var(--bg-primary)",
                        border: "1px solid var(--border-color)",
                      }}
                    >
                      <div style={{ fontSize: "0.72rem", color: "var(--text-secondary)" }}>
                        👤 Shaxsiy / 👥 Guruh oxirgi
                      </div>
                      <div style={{ fontSize: "0.78rem", fontWeight: 600, marginTop: "2px" }}>
                        👤 {formatDateTime(user.lastPrivateAt)}
                      </div>
                      <div style={{ fontSize: "0.78rem", fontWeight: 600, marginTop: "2px" }}>
                        👥 {formatDateTime(user.lastGroupAt)}
                      </div>
                    </div>
                  </div>
                </div>
              </div>

              {/* 3 KPI kartasi */}
              <div className="grid-cards">
                <StatCard
                  title="Umumiy natija"
                  value={`${summary.overall.avgPercentage}%`}
                  icon="🎯"
                  description={`${summary.overall.attempts} ta urinish • ${summary.overall.uniqueQuizzes} ta test • O'tish: ${summary.overall.passRate}%`}
                />
                <StatCard
                  title="Shaxsiy chat"
                  value={`${summary.private.avgPercentage}%`}
                  icon="👤"
                  description={`${summary.private.attempts} ta urinish • ${summary.private.uniqueQuizzes} ta test • Eng yaxshi: ${summary.private.bestPercentage}%`}
                />
                <StatCard
                  title="Guruhlar"
                  value={`${summary.group.avgPercentage}%`}
                  icon="👥"
                  description={`${summary.group.attempts} ta urinish • ${summary.group.uniqueQuizzes} ta test • Eng yaxshi: ${summary.group.bestPercentage}%`}
                />
              </div>

              {/* Yo'nalishlar bo'yicha o'zlashtirish */}
              <div className="content-card">
                <div className="card-header">
                  <h3 className="card-title">📈 Yo&apos;nalishlar bo&apos;yicha o&apos;zlashtirish</h3>
                </div>

                <div style={{ padding: "1.25rem" }}>
                  {trackSummaries.length === 0 ? (
                    <p style={{ color: "var(--text-secondary)", margin: 0 }}>
                      Yo&apos;nalishlar bo&apos;yicha ma&apos;lumot topilmadi.
                    </p>
                  ) : (
                    <div
                      style={{
                        display: "grid",
                        gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))",
                        gap: "1rem",
                      }}
                    >
                      {trackSummaries.map((ts) => {
                        const meta = getTrackUiMeta(ts.trackId);
                        const isEnrolled = user.tracks.includes(ts.trackId);
                        return (
                          <div
                            key={ts.trackId}
                            style={{
                              padding: "1rem",
                              borderRadius: "var(--radius-md)",
                              background: "var(--bg-primary)",
                              border: `1px solid ${isEnrolled ? `${meta.badgeColor}66` : "var(--border-color)"}`,
                            }}
                          >
                            <div
                              style={{
                                display: "flex",
                                justifyContent: "space-between",
                                alignItems: "center",
                                gap: "0.5rem",
                                marginBottom: "0.5rem",
                              }}
                            >
                              <div style={{ fontWeight: 700, fontSize: "0.92rem" }}>
                                {meta.icon} {ts.title}
                              </div>
                              <span
                                style={{
                                  fontSize: "0.72rem",
                                  padding: "2px 7px",
                                  borderRadius: "999px",
                                  background: isEnrolled ? `${meta.badgeColor}22` : "rgba(148,163,184,0.14)",
                                  color: isEnrolled ? meta.badgeColor : "var(--text-secondary)",
                                  fontWeight: 600,
                                  whiteSpace: "nowrap",
                                }}
                              >
                                {isEnrolled ? "A'zo" : "A'zo emas"}
                              </span>
                            </div>

                            <div
                              style={{
                                display: "flex",
                                justifyContent: "space-between",
                                fontSize: "0.82rem",
                                color: "var(--text-secondary)",
                                marginBottom: "0.4rem",
                              }}
                            >
                              <span>
                                Yechilgan:{" "}
                                <strong style={{ color: "var(--text-primary)" }}>
                                  {ts.solvedAnyCount}
                                </strong>{" "}
                                / {ts.totalActiveModules}
                              </span>
                              <strong style={{ color: meta.badgeColor }}>{ts.completionPercent}%</strong>
                            </div>

                            <div className="progress-track" style={{ marginBottom: "0.65rem" }}>
                              <div
                                className="progress-fill"
                                style={{
                                  width: `${Math.min(100, Math.max(0, ts.completionPercent))}%`,
                                  background: meta.badgeColor,
                                }}
                              />
                            </div>

                            <div
                              style={{
                                display: "flex",
                                flexDirection: "column",
                                gap: "2px",
                                fontSize: "0.78rem",
                                color: "var(--text-secondary)",
                              }}
                            >
                              <div>
                                👤 Shaxsiy: {ts.solvedPrivateCount} ta modul (o&apos;rt. {ts.avgPrivatePercentage}%)
                              </div>
                              <div>
                                👥 Guruh: {ts.solvedGroupCount} ta modul (o&apos;rt. {ts.avgGroupPercentage}%)
                              </div>
                              <div>
                                ✅ O&apos;tilgan modullar: <strong style={{ color: "#34d399" }}>{ts.passedCount}</strong>
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>

              {/* Filtrlar */}
              <div className="content-card">
                <div
                  style={{
                    padding: "1rem 1.25rem",
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    gap: "1rem",
                    flexWrap: "wrap",
                  }}
                >
                  <div>
                    <div style={{ fontSize: "0.78rem", color: "var(--text-secondary)", marginBottom: "0.4rem" }}>
                      Muhit bo&apos;yicha filtr
                    </div>
                    <div style={{ display: "flex", gap: "0.45rem", flexWrap: "wrap" }}>
                      {(
                        [
                          { id: "all", label: "🌐 Barchasi" },
                          { id: "private", label: "👤 Shaxsiy chat" },
                          { id: "group", label: "👥 Guruhlar" },
                        ] as const
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setScope(opt.id)}
                          className={`btn ${scope === opt.id ? "btn-primary" : "btn-outline"}`}
                          style={{ padding: "0.35rem 0.8rem", fontSize: "0.8rem" }}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div>
                    <div style={{ fontSize: "0.78rem", color: "var(--text-secondary)", marginBottom: "0.4rem" }}>
                      Yo&apos;nalish bo&apos;yicha filtr
                    </div>
                    <div style={{ display: "flex", gap: "0.45rem", flexWrap: "wrap" }}>
                      <button
                        type="button"
                        onClick={() => setTrackId("all")}
                        className={`btn ${trackId === "all" ? "btn-primary" : "btn-outline"}`}
                        style={{ padding: "0.35rem 0.8rem", fontSize: "0.8rem" }}
                      >
                        Barchasi
                      </button>
                      {KURS_TRACKS_UI.map((t) => {
                        const active = trackId === t.id;
                        return (
                          <button
                            key={t.id}
                            type="button"
                            onClick={() => setTrackId(t.id)}
                            className={`btn ${active ? "" : "btn-outline"}`}
                            style={
                              active
                                ? {
                                    padding: "0.35rem 0.8rem",
                                    fontSize: "0.8rem",
                                    background: t.badgeColor,
                                    color: "#0b0f19",
                                    borderColor: t.badgeColor,
                                    fontWeight: 700,
                                  }
                                : { padding: "0.35rem 0.8rem", fontSize: "0.8rem" }
                            }
                          >
                            {t.icon} {t.shortTitle}
                          </button>
                        );
                      })}
                      <button
                        type="button"
                        onClick={() => setTrackId("asosiy")}
                        className={`btn ${trackId === "asosiy" ? "btn-primary" : "btn-outline"}`}
                        style={{ padding: "0.35rem 0.8rem", fontSize: "0.8rem" }}
                      >
                        🟢 Asosiy
                      </button>
                    </div>
                  </div>
                </div>
              </div>

              {/* 2 ustunli Modullar matritsasi */}
              <div className="content-card">
                <div className="card-header">
                  <h3 className="card-title">
                    🧩 Modullar matritsasi (Shaxsiy vs Guruh) — {moduleMatrix.length} ta
                  </h3>
                </div>

                {moduleMatrix.length === 0 ? (
                  <p style={{ padding: "1.5rem", color: "var(--text-secondary)", margin: 0 }}>
                    {trackId === "asosiy"
                      ? "«Asosiy» umumiy testlari uchun kurs modullari matritsasi qo'llanilmaydi — quyidagi urinishlar tarixiga qarang."
                      : "Tanlangan filtr bo'yicha kurs modullari topilmadi."}
                  </p>
                ) : (
                  <div className="table-responsive">
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>Yo&apos;nalish</th>
                          <th>Turi</th>
                          <th>Dars / Mavzu</th>
                          <th>Savollar</th>
                          <th>👤 Shaxsiy chat</th>
                          <th>👥 Guruhlar</th>
                        </tr>
                      </thead>
                      <tbody>
                        {moduleMatrix.map((mod) => {
                          const tMeta = getTrackUiMeta(mod.trackId);
                          const cMeta = getContentTypeUiMeta(mod.tur);
                          return (
                            <tr key={`${mod.trackId}-${mod.tur}-${mod.quizId}`}>
                              <td>
                                <span
                                  style={{
                                    fontSize: "0.76rem",
                                    padding: "2px 8px",
                                    borderRadius: "999px",
                                    background: `${tMeta.badgeColor}18`,
                                    color: tMeta.badgeColor,
                                    fontWeight: 600,
                                    whiteSpace: "nowrap",
                                  }}
                                >
                                  {tMeta.icon} {tMeta.shortTitle}
                                </span>
                              </td>
                              <td style={{ whiteSpace: "nowrap", fontSize: "0.82rem" }}>
                                {cMeta.icon} {cMeta.label}
                              </td>
                              <td>
                                <div style={{ fontWeight: 600 }}>{mod.mavzu}</div>
                                <div style={{ fontSize: "0.75rem", color: "var(--text-secondary)" }}>
                                  #{mod.darsNumber} • <code>{mod.quizId}</code>
                                </div>
                              </td>
                              <td>{mod.testlarSoni} ta</td>
                              <td>{renderScopeCell(mod.private, mod.testlarSoni, scope === "group")}</td>
                              <td>{renderScopeCell(mod.group, mod.testlarSoni, scope === "private")}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              {/* So'nggi urinishlar jadvali */}
              <div className="content-card">
                <div className="card-header">
                  <h3 className="card-title">
                    🕒 So&apos;nggi urinishlar tarixi — {recentAttempts.length} ta
                  </h3>
                </div>

                {recentAttempts.length === 0 ? (
                  <p style={{ padding: "1.5rem", color: "var(--text-secondary)", margin: 0 }}>
                    Tanlangan filtrlar bo&apos;yicha urinishlar tarixi topilmadi.
                  </p>
                ) : (
                  <div className="table-responsive">
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>Sana</th>
                          <th>Muhit</th>
                          <th>Yo&apos;nalish</th>
                          <th>Test</th>
                          <th>To&apos;g&apos;ri javob</th>
                          <th>Foiz / Holat</th>
                          <th>Vaqt</th>
                        </tr>
                      </thead>
                      <tbody>
                        {recentAttempts.map((att) => {
                          const tMeta = getTrackUiMeta(att.trackId);
                          const cMeta = att.tur ? getContentTypeUiMeta(att.tur) : null;
                          return (
                            <tr key={`${att.sessionId}-${att.quizId}-${att.createdAt}`}>
                              <td style={{ fontSize: "0.8rem", whiteSpace: "nowrap" }}>
                                {formatDateTime(att.createdAt)}
                              </td>
                              <td>
                                {att.scope === "private" ? (
                                  <span style={{ fontSize: "0.8rem", color: "#38bdf8", fontWeight: 600 }}>
                                    👤 Shaxsiy
                                  </span>
                                ) : (
                                  <Link
                                    href={`/results?chatId=${encodeURIComponent(String(att.chatId))}`}
                                    style={{
                                      fontSize: "0.8rem",
                                      color: "#a78bfa",
                                      fontWeight: 600,
                                      textDecoration: "underline",
                                    }}
                                  >
                                    👥 Guruh ({att.chatId})
                                  </Link>
                                )}
                              </td>
                              <td>
                                <span
                                  style={{
                                    fontSize: "0.76rem",
                                    padding: "2px 8px",
                                    borderRadius: "999px",
                                    background: `${tMeta.badgeColor}18`,
                                    color: tMeta.badgeColor,
                                    fontWeight: 600,
                                    whiteSpace: "nowrap",
                                  }}
                                >
                                  {tMeta.icon} {tMeta.shortTitle}
                                </span>
                              </td>
                              <td>
                                <div style={{ fontWeight: 600 }}>{att.quizTitle}</div>
                                <div style={{ fontSize: "0.75rem", color: "var(--text-secondary)" }}>
                                  <code>{att.quizId}</code>
                                  {cMeta && (
                                    <span>
                                      {" "}
                                      • {cMeta.icon} {cMeta.label}
                                      {att.darsNumber ? ` #${att.darsNumber}` : ""}
                                    </span>
                                  )}
                                </div>
                              </td>
                              <td>
                                <strong>{att.score}</strong> / {att.totalQuestions}
                                <div style={{ fontSize: "0.74rem", color: "var(--text-secondary)" }}>
                                  Javob berilgan: {att.answersCount}
                                </div>
                              </td>
                              <td>
                                <div style={{ display: "flex", alignItems: "center", gap: "0.45rem" }}>
                                  <strong style={{ color: getPercentColor(att.percentage) }}>
                                    {att.percentage}%
                                  </strong>
                                  <span
                                    className={att.passed ? "badge badge-success" : "badge badge-danger"}
                                    style={{ fontSize: "0.7rem", textTransform: "none" }}
                                  >
                                    {att.passed ? "O'tdi" : "O'tmadi"}
                                  </span>
                                </div>
                              </td>
                              <td style={{ fontSize: "0.82rem", whiteSpace: "nowrap" }}>
                                {formatDuration(att.totalTimeSeconds)}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </>
          )}
        </main>
      </div>
    </div>
  );
}
