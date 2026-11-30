"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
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

interface AnalyticsKpis {
  totalParticipants: number;
  activeParticipantsInPeriod: number;
  passiveParticipantsCount: number;
  totalAttempts: number;
  privateAttempts: number;
  groupAttempts: number;
  avgPercentage: number;
  passRate: number;
}

interface DailyActivityRow {
  date: string;
  total: number;
  privateCount: number;
  groupCount: number;
  uniqueStudents: number;
  avgPercentage: number;
}

interface DifficultLessonRow {
  quizId: string;
  quizTitle: string;
  trackId: ResultTrackId;
  tur: KursContentType | null;
  darsNumber: number | null;
  attemptsCount: number;
  uniqueStudents: number;
  avgPercentage: number;
  passRate: number;
}

interface PassiveParticipantRow {
  userId: number;
  ism: string;
  tracks: KursTrackId[];
  lastActivityAt: string | null;
  daysSinceLastActivity: number | null;
  solvedModulesCount: number;
  privateAttempts: number;
  groupAttempts: number;
}

interface ParticipantRankingRow {
  userId: number;
  ism: string;
  tracks: KursTrackId[];
  privateAttempts: number;
  groupAttempts: number;
  totalAttempts: number;
  solvedModulesCount: number;
  passedModulesCount: number;
  avgPercentage: number;
  lastActivityAt: string | null;
}

interface AnalyticsResponse {
  ok: boolean;
  error?: string;
  trackId: "all" | KursTrackId;
  scope: "all" | ResultScope;
  days: number;
  passiveDays: number;
  kpis: AnalyticsKpis;
  dailyActivity: DailyActivityRow[];
  difficultLessons: DifficultLessonRow[];
  passiveParticipants: PassiveParticipantRow[];
  participantRankings: ParticipantRankingRow[];
}

function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return "Hali yechmagan";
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

function getPercentColor(pct: number): string {
  if (pct >= 70) return "#34d399";
  if (pct >= 50) return "#fbbf24";
  return "#f87171";
}

function extractFilename(disposition: string | null, fallback: string): string {
  if (!disposition) return fallback;
  const match = disposition.match(/filename="?([^";\r\n]+)"?/i);
  return match && match[1] ? match[1] : fallback;
}

export default function KursAnalitikaPage() {
  const router = useRouter();
  const { adminUser, sessionState, isReady, retryAttempt, maxRetries, retrySession } = useAdminSession();
  const [sidebarOpen, setSidebarOpen] = useState(false);

  const [trackId, setTrackId] = useState<"all" | KursTrackId>("all");
  const [scope, setScope] = useState<"all" | ResultScope>("all");
  const [days, setDays] = useState<7 | 14 | 30>(14);
  const [passiveDays, setPassiveDays] = useState<3 | 5 | 7 | 14>(5);

  const [data, setData] = useState<AnalyticsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [exporting, setExporting] = useState<"summary" | "attempts" | null>(null);

  const fetchAnalytics = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({
        trackId,
        scope,
        days: String(days),
        passiveDays: String(passiveDays),
      });
      const res = await fetch(`/api/kurs/analitika?${qs.toString()}`, {
        cache: "no-store",
      });
      if (res.status === 401) {
        router.push("/login");
        return;
      }
      const json = (await res.json().catch(() => null)) as AnalyticsResponse | null;
      if (!res.ok || !json?.ok) {
        setError(json?.error || "Kurs analitikasini yuklab bo'lmadi.");
        setLoading(false);
        return;
      }
      setData(json);
    } catch {
      setError("Server bilan aloqa o'rnatib bo'lmadi.");
    } finally {
      setLoading(false);
    }
  }, [trackId, scope, days, passiveDays, router]);

  useEffect(() => {
    if (!isReady) return;
    void fetchAnalytics();
  }, [isReady, fetchAnalytics]);

  const handleExportCsv = async (exportType: "summary" | "attempts") => {
    setExporting(exportType);
    setError(null);
    let objectUrl: string | null = null;
    try {
      const qs = new URLSearchParams({
        trackId,
        scope,
        type: exportType,
      });
      const res = await fetch(`/api/kurs/eksport?${qs.toString()}`, {
        cache: "no-store",
      });
      if (res.status === 401) {
        router.push("/login");
        return;
      }
      if (!res.ok) {
        const errJson = (await res.json().catch(() => null)) as { error?: string } | null;
        setError(errJson?.error || "CSV eksport qilishda xatolik yuz berdi.");
        return;
      }
      const blob = await res.blob();
      const filename = extractFilename(
        res.headers.get("Content-Disposition"),
        `kurs-${exportType}-${trackId}-${scope}.csv`
      );
      objectUrl = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = objectUrl;
      anchor.download = filename;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
    } catch {
      setError("CSV faylini yuklab olishda tarmoq xatosi yuz berdi.");
    } finally {
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      setExporting(null);
    }
  };

  const kpis = data?.kpis;
  const dailyActivity = data?.dailyActivity || [];
  const difficultLessons = data?.difficultLessons || [];
  const passiveParticipants = data?.passiveParticipants || [];
  const participantRankings = data?.participantRankings || [];
  const maxDailyTotal = Math.max(1, ...dailyActivity.map((d) => d.total));

  return (
    <div className="app-layout">
      <Sidebar isOpen={sidebarOpen} onClose={() => setSidebarOpen(false)} />

      <div className="main-content">
        <Header
          title="Kurs analitikasi va passiv monitoring"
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

          {/* Filters & CSV Export Bar */}
          <div className="content-card" style={{ marginBottom: "1.25rem" }}>
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "flex-start",
                gap: "1rem",
                flexWrap: "wrap",
                marginBottom: "1rem",
              }}
            >
              <div>
                <div style={{ fontSize: "0.78rem", color: "var(--text-secondary)", marginBottom: "0.4rem" }}>
                  Yo&apos;nalish
                </div>
                <div className="filter-strip">
                  <button
                    type="button"
                    onClick={() => setTrackId("all")}
                    className="btn"
                    style={{
                      padding: "0.4rem 0.85rem",
                      fontSize: "0.82rem",
                      background: trackId === "all" ? "var(--accent)" : "rgba(255,255,255,0.04)",
                      color: trackId === "all" ? "#0f172a" : "var(--text-primary)",
                      border: "1px solid var(--border)",
                      fontWeight: trackId === "all" ? 700 : 500,
                    }}
                  >
                    🌐 Barcha yo&apos;nalishlar
                  </button>
                  {KURS_TRACKS_UI.map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => setTrackId(t.id)}
                      className="btn"
                      style={{
                        padding: "0.4rem 0.85rem",
                        fontSize: "0.82rem",
                        background: trackId === t.id ? t.badgeColor : "rgba(255,255,255,0.04)",
                        color: trackId === t.id ? "#0f172a" : "var(--text-primary)",
                        border: "1px solid var(--border)",
                        fontWeight: trackId === t.id ? 700 : 500,
                      }}
                    >
                      {t.icon} {t.shortTitle}
                    </button>
                  ))}
                </div>
              </div>

              <div style={{ display: "flex", gap: "0.6rem", flexWrap: "wrap" }}>
                <button
                  type="button"
                  onClick={() => void handleExportCsv("summary")}
                  disabled={exporting !== null}
                  className="btn"
                  style={{
                    background: "rgba(16, 185, 129, 0.15)",
                    border: "1px solid rgba(16, 185, 129, 0.35)",
                    color: "#34d399",
                  }}
                >
                  {exporting === "summary" ? "⏳ Yuklanmoqda..." : "📥 Jamlanma CSV"}
                </button>
                <button
                  type="button"
                  onClick={() => void handleExportCsv("attempts")}
                  disabled={exporting !== null}
                  className="btn"
                  style={{
                    background: "rgba(56, 189, 248, 0.15)",
                    border: "1px solid rgba(56, 189, 248, 0.35)",
                    color: "#38bdf8",
                  }}
                >
                  {exporting === "attempts" ? "⏳ Yuklanmoqda..." : "📥 Urinishlar CSV"}
                </button>
                <button
                  type="button"
                  onClick={() => void fetchAnalytics()}
                  disabled={loading}
                  className="btn btn-primary"
                >
                  {loading ? "⏳..." : "🔄 Yangilash"}
                </button>
              </div>
            </div>

            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                gap: "1rem",
                flexWrap: "wrap",
              }}
            >
              <div>
                <div style={{ fontSize: "0.78rem", color: "var(--text-secondary)", marginBottom: "0.35rem" }}>
                  Muhit (Scope)
                </div>
                <div className="filter-strip">
                  {(
                    [
                      { id: "all", label: "Barchasi" },
                      { id: "private", label: "👤 Shaxsiy" },
                      { id: "group", label: "👥 Guruh" },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setScope(opt.id)}
                      className="btn"
                      style={{
                        padding: "0.35rem 0.75rem",
                        fontSize: "0.8rem",
                        background: scope === opt.id ? "var(--accent)" : "rgba(255,255,255,0.04)",
                        color: scope === opt.id ? "#0f172a" : "var(--text-primary)",
                        border: "1px solid var(--border)",
                        fontWeight: scope === opt.id ? 700 : 500,
                      }}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div style={{ display: "flex", gap: "1rem", flexWrap: "wrap" }}>
                <div>
                  <div style={{ fontSize: "0.78rem", color: "var(--text-secondary)", marginBottom: "0.35rem" }}>
                    Faollik davri
                  </div>
                  <div className="filter-strip">
                    {([7, 14, 30] as const).map((d) => (
                      <button
                        key={d}
                        type="button"
                        onClick={() => setDays(d)}
                        className="btn"
                        style={{
                          padding: "0.35rem 0.7rem",
                          fontSize: "0.8rem",
                          background: days === d ? "var(--accent)" : "rgba(255,255,255,0.04)",
                          color: days === d ? "#0f172a" : "var(--text-primary)",
                          border: "1px solid var(--border)",
                          fontWeight: days === d ? 700 : 500,
                        }}
                      >
                        {d} kun
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <div style={{ fontSize: "0.78rem", color: "var(--text-secondary)", marginBottom: "0.35rem" }}>
                    Passivlik chegarasi
                  </div>
                  <div className="filter-strip">
                    {([3, 5, 7, 14] as const).map((pd) => (
                      <button
                        key={pd}
                        type="button"
                        onClick={() => setPassiveDays(pd)}
                        className="btn"
                        style={{
                          padding: "0.35rem 0.7rem",
                          fontSize: "0.8rem",
                          background: passiveDays === pd ? "#f59e0b" : "rgba(255,255,255,0.04)",
                          color: passiveDays === pd ? "#0f172a" : "var(--text-primary)",
                          border: "1px solid var(--border)",
                          fontWeight: passiveDays === pd ? 700 : 500,
                        }}
                      >
                        {pd}+ kun
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          </div>

          {error && (
            <div className="alert alert-danger" style={{ marginBottom: "1.25rem" }}>
              {error}
            </div>
          )}

          {!data && loading && (
            <div className="content-card" style={{ textAlign: "center", padding: "3rem 1rem" }}>
              <div style={{ fontSize: "1rem", color: "var(--text-secondary)" }}>
                ⏳ Analitika ma&apos;lumotlari hisoblanmoqda...
              </div>
            </div>
          )}

          {data && kpis && (
            <>
              {/* KPI Grid */}
              <div className="grid-cards" style={{ marginBottom: "1.25rem" }}>
                <StatCard
                  title="Faol / Jami o'quvchilar"
                  value={`${kpis.activeParticipantsInPeriod} / ${kpis.totalParticipants}`}
                  icon="👥"
                  description={`Oxirgi ${data.days} kunda faol • Passiv: ${kpis.passiveParticipantsCount} ta`}
                />
                <StatCard
                  title="Jami urinishlar"
                  value={kpis.totalAttempts}
                  icon="📝"
                  description={`👤 Shaxsiy: ${kpis.privateAttempts} • 👥 Guruh: ${kpis.groupAttempts}`}
                />
                <StatCard
                  title="O'rtacha natija"
                  value={`${kpis.avgPercentage}%`}
                  icon="📊"
                  description={`O'tish ko'rsatkichi: ${kpis.passRate}%`}
                />
                <StatCard
                  title={`Passiv (${data.passiveDays}+ kun)`}
                  value={kpis.passiveParticipantsCount}
                  icon="⏰"
                  description="Nazorat talab qiluvchi o'quvchilar"
                />
              </div>

              {/* Pure-CSS Daily Activity Vertical Bar Chart */}
              <div className="content-card" style={{ marginBottom: "1.25rem" }}>
                <div
                  className="card-header"
                  style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "0.75rem" }}
                >
                  <h3 className="card-title">📅 Kunlik faollik grafigi (oxirgi {data.days} kun)</h3>
                  <div style={{ display: "flex", gap: "1rem", fontSize: "0.8rem", color: "var(--text-secondary)" }}>
                    <span style={{ display: "inline-flex", alignItems: "center", gap: "0.35rem" }}>
                      <span
                        style={{
                          width: "10px",
                          height: "10px",
                          borderRadius: "2px",
                          background: "#38bdf8",
                          display: "inline-block",
                        }}
                      />
                      Shaxsiy chat
                    </span>
                    <span style={{ display: "inline-flex", alignItems: "center", gap: "0.35rem" }}>
                      <span
                        style={{
                          width: "10px",
                          height: "10px",
                          borderRadius: "2px",
                          background: "#a78bfa",
                          display: "inline-block",
                        }}
                      />
                      Guruhlar
                    </span>
                  </div>
                </div>

                {dailyActivity.length === 0 ? (
                  <p style={{ color: "var(--text-secondary)", margin: 0 }}>
                    Tanlangan davr uchun kunlik faollik ma&apos;lumotlari yo&apos;q.
                  </p>
                ) : (
                  <div style={{ overflowX: "auto", paddingBottom: "0.5rem" }}>
                    <div
                      style={{
                        display: "flex",
                        alignItems: "flex-end",
                        gap: "0.45rem",
                        minWidth: `${Math.max(520, dailyActivity.length * 36)}px`,
                        height: "220px",
                        paddingTop: "1.75rem",
                        paddingLeft: "0.25rem",
                        paddingRight: "0.25rem",
                        borderBottom: "1px solid var(--border)",
                      }}
                    >
                      {dailyActivity.map((day) => {
                        const barAreaHeight = 150;
                        const totalHeight = day.total > 0 ? Math.max(6, Math.round((day.total / maxDailyTotal) * barAreaHeight)) : 2;
                        const privRatio = day.total > 0 ? day.privateCount / day.total : 0;
                        const privHeight = day.total > 0 ? Math.round(totalHeight * privRatio) : 0;
                        const grpHeight = day.total > 0 ? Math.max(0, totalHeight - privHeight) : 0;
                        const shortDate = day.date.slice(5);

                        return (
                          <div
                            key={day.date}
                            title={`${day.date}: Jami ${day.total} ta (Shaxsiy: ${day.privateCount}, Guruh: ${day.groupCount}) • ${day.uniqueStudents} o'quvchi • O'rtacha ${day.avgPercentage}%`}
                            style={{
                              flex: "1 1 0",
                              minWidth: "28px",
                              display: "flex",
                              flexDirection: "column",
                              alignItems: "center",
                              justifyContent: "flex-end",
                              height: "100%",
                            }}
                          >
                            <div
                              style={{
                                fontSize: "0.7rem",
                                color: day.total > 0 ? "var(--text-primary)" : "var(--text-secondary)",
                                fontWeight: day.total > 0 ? 600 : 400,
                                marginBottom: "4px",
                              }}
                            >
                              {day.total}
                            </div>

                            <div
                              style={{
                                width: "100%",
                                maxWidth: "26px",
                                height: `${totalHeight}px`,
                                display: "flex",
                                flexDirection: "column",
                                justifyContent: "flex-end",
                                borderRadius: "5px 5px 0 0",
                                overflow: "hidden",
                                background: day.total === 0 ? "rgba(148,163,184,0.18)" : "transparent",
                              }}
                            >
                              {grpHeight > 0 && (
                                <div
                                  style={{
                                    width: "100%",
                                    height: `${grpHeight}px`,
                                    background: "#a78bfa",
                                  }}
                                />
                              )}
                              {privHeight > 0 && (
                                <div
                                  style={{
                                    width: "100%",
                                    height: `${privHeight}px`,
                                    background: "#38bdf8",
                                  }}
                                />
                              )}
                            </div>

                            <div
                              style={{
                                fontSize: "0.68rem",
                                color: "var(--text-secondary)",
                                marginTop: "6px",
                                whiteSpace: "nowrap",
                              }}
                            >
                              {shortDate}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>

              {/* Passive Student Monitoring Table */}
              <div className="content-card" style={{ marginBottom: "1.25rem" }}>
                <div className="card-header">
                  <h3 className="card-title">
                    ⏰ Passiv o&apos;quvchilar nazorati ({data.passiveDays}+ kun faolsiz) — {passiveParticipants.length} ta
                  </h3>
                </div>

                {passiveParticipants.length === 0 ? (
                  <p style={{ color: "#34d399", margin: 0 }}>
                    ✅ Ajoyib! Tanlangan chegara bo&apos;yicha passiv o&apos;quvchilar yo&apos;q.
                  </p>
                ) : (
                  <div className="table-responsive">
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>O&apos;quvchi</th>
                          <th>Yo&apos;nalishlar</th>
                          <th>Oxirgi faollik</th>
                          <th>Faolsizlik</th>
                          <th>Yechilgan / Urinishlar</th>
                          <th>Profil</th>
                        </tr>
                      </thead>
                      <tbody>
                        {passiveParticipants.map((p) => (
                          <tr key={p.userId}>
                            <td>
                              <Link
                                href={`/kurs-ishtirokchilari/${p.userId}`}
                                style={{ fontWeight: 700, color: "var(--accent)", textDecoration: "none" }}
                              >
                                {p.ism}
                              </Link>
                              <div style={{ fontSize: "0.74rem", color: "var(--text-secondary)" }}>
                                ID: {p.userId}
                              </div>
                            </td>
                            <td>
                              <div style={{ display: "flex", gap: "0.3rem", flexWrap: "wrap" }}>
                                {p.tracks.map((tid) => {
                                  const meta = getTrackUiMeta(tid);
                                  return (
                                    <span
                                      key={tid}
                                      style={{
                                        fontSize: "0.72rem",
                                        padding: "2px 7px",
                                        borderRadius: "999px",
                                        background: `${meta.badgeColor}18`,
                                        color: meta.badgeColor,
                                        fontWeight: 600,
                                      }}
                                    >
                                      {meta.icon} {meta.shortTitle}
                                    </span>
                                  );
                                })}
                              </div>
                            </td>
                            <td style={{ fontSize: "0.82rem", whiteSpace: "nowrap" }}>
                              {formatDateTime(p.lastActivityAt)}
                            </td>
                            <td>
                              <span
                                style={{
                                  fontSize: "0.78rem",
                                  padding: "2px 8px",
                                  borderRadius: "999px",
                                  fontWeight: 700,
                                  background:
                                    p.daysSinceLastActivity === null || p.daysSinceLastActivity >= 10
                                      ? "rgba(239, 68, 68, 0.16)"
                                      : "rgba(245, 158, 11, 0.16)",
                                  color:
                                    p.daysSinceLastActivity === null || p.daysSinceLastActivity >= 10
                                      ? "#f87171"
                                      : "#fbbf24",
                                }}
                              >
                                {p.daysSinceLastActivity === null
                                  ? "Hali yechmagan"
                                  : `${p.daysSinceLastActivity} kun oldin`}
                              </span>
                            </td>
                            <td style={{ fontSize: "0.82rem" }}>
                              <strong>{p.solvedModulesCount}</strong> modul
                              <div style={{ fontSize: "0.74rem", color: "var(--text-secondary)" }}>
                                👤 {p.privateAttempts} • 👥 {p.groupAttempts}
                              </div>
                            </td>
                            <td>
                              <Link
                                href={`/kurs-ishtirokchilari/${p.userId}`}
                                className="btn"
                                style={{
                                  padding: "0.3rem 0.65rem",
                                  fontSize: "0.78rem",
                                  background: "rgba(56, 189, 248, 0.14)",
                                  color: "#38bdf8",
                                  border: "1px solid rgba(56, 189, 248, 0.3)",
                                }}
                              >
                                Batafsil →
                              </Link>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              {/* Difficult Lessons Ranking */}
              <div className="content-card" style={{ marginBottom: "1.25rem" }}>
                <div className="card-header">
                  <h3 className="card-title">
                    ⚠️ Eng qiyin mavzular va darslar — {difficultLessons.length} ta
                  </h3>
                </div>

                {difficultLessons.length === 0 ? (
                  <p style={{ color: "var(--text-secondary)", margin: 0 }}>
                    Hozircha qiyinlik reytingini shakllantirish uchun yetarli urinishlar yo&apos;q.
                  </p>
                ) : (
                  <div className="table-responsive">
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>#</th>
                          <th>Yo&apos;nalish</th>
                          <th>Mavzu / Test</th>
                          <th>Urinishlar / O&apos;quvchi</th>
                          <th>O&apos;rtacha ball</th>
                          <th>O&apos;tish ko&apos;rsatkichi</th>
                        </tr>
                      </thead>
                      <tbody>
                        {difficultLessons.map((lesson, idx) => {
                          const tMeta = getTrackUiMeta(lesson.trackId);
                          const cMeta = lesson.tur ? getContentTypeUiMeta(lesson.tur) : null;
                          return (
                            <tr key={`${lesson.trackId}-${lesson.quizId}`}>
                              <td style={{ fontWeight: 700, color: "var(--text-secondary)" }}>
                                {idx + 1}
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
                                <Link
                                  href={`/results?quizId=${encodeURIComponent(lesson.quizId)}`}
                                  style={{ fontWeight: 600, color: "var(--text-primary)", textDecoration: "none" }}
                                >
                                  {lesson.quizTitle}
                                </Link>
                                <div style={{ fontSize: "0.75rem", color: "var(--text-secondary)" }}>
                                  <code>{lesson.quizId}</code>
                                  {cMeta && (
                                    <span>
                                      {" "}
                                      • {cMeta.icon} {cMeta.label}
                                      {lesson.darsNumber ? ` #${lesson.darsNumber}` : ""}
                                    </span>
                                  )}
                                </div>
                              </td>
                              <td style={{ fontSize: "0.84rem" }}>
                                <strong>{lesson.attemptsCount}</strong> ta urinish •{" "}
                                {lesson.uniqueStudents} o&apos;quvchi
                              </td>
                              <td>
                                <strong style={{ color: getPercentColor(lesson.avgPercentage) }}>
                                  {lesson.avgPercentage}%
                                </strong>
                              </td>
                              <td>
                                <div style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}>
                                  <div className="progress-track" style={{ width: "80px" }}>
                                    <div
                                      className="progress-fill"
                                      style={{
                                        width: `${Math.min(100, Math.max(0, lesson.passRate))}%`,
                                        background: getPercentColor(lesson.passRate),
                                      }}
                                    />
                                  </div>
                                  <span style={{ fontSize: "0.82rem", fontWeight: 600 }}>
                                    {lesson.passRate}%
                                  </span>
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              {/* Active Student Rankings */}
              <div className="content-card">
                <div className="card-header">
                  <h3 className="card-title">
                    🏆 Ishtirokchilar faollik reytingi — {participantRankings.length} ta
                  </h3>
                </div>

                {participantRankings.length === 0 ? (
                  <p style={{ color: "var(--text-secondary)", margin: 0 }}>
                    Ishtirokchilar reytingi hozircha bo&apos;sh.
                  </p>
                ) : (
                  <div className="table-responsive">
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>#</th>
                          <th>O&apos;quvchi</th>
                          <th>Yo&apos;nalishlar</th>
                          <th>Modullar (O&apos;tgan)</th>
                          <th>Urinishlar (👤 / 👥)</th>
                          <th>O&apos;rtacha (%)</th>
                          <th>Oxirgi faollik</th>
                        </tr>
                      </thead>
                      <tbody>
                        {participantRankings.map((r, idx) => (
                          <tr key={r.userId}>
                            <td style={{ fontWeight: 700, color: idx < 3 ? "#fbbf24" : "var(--text-secondary)" }}>
                              {idx + 1}
                            </td>
                            <td>
                              <Link
                                href={`/kurs-ishtirokchilari/${r.userId}`}
                                style={{ fontWeight: 700, color: "var(--accent)", textDecoration: "none" }}
                              >
                                {r.ism}
                              </Link>
                              <div style={{ fontSize: "0.74rem", color: "var(--text-secondary)" }}>
                                ID: {r.userId}
                              </div>
                            </td>
                            <td>
                              <div style={{ display: "flex", gap: "0.3rem", flexWrap: "wrap" }}>
                                {r.tracks.map((tid) => {
                                  const meta = getTrackUiMeta(tid);
                                  return (
                                    <span
                                      key={tid}
                                      style={{
                                        fontSize: "0.72rem",
                                        padding: "2px 7px",
                                        borderRadius: "999px",
                                        background: `${meta.badgeColor}18`,
                                        color: meta.badgeColor,
                                        fontWeight: 600,
                                      }}
                                    >
                                      {meta.icon} {meta.shortTitle}
                                    </span>
                                  );
                                })}
                              </div>
                            </td>
                            <td>
                              <strong>{r.solvedModulesCount}</strong> ta modul{" "}
                              <span style={{ fontSize: "0.78rem", color: "#34d399" }}>
                                (✅ {r.passedModulesCount})
                              </span>
                            </td>
                            <td style={{ fontSize: "0.84rem" }}>
                              <strong>{r.totalAttempts}</strong>{" "}
                              <span style={{ color: "var(--text-secondary)" }}>
                                (👤 {r.privateAttempts} / 👥 {r.groupAttempts})
                              </span>
                            </td>
                            <td>
                              <strong style={{ color: getPercentColor(r.avgPercentage) }}>
                                {r.avgPercentage}%
                              </strong>
                            </td>
                            <td style={{ fontSize: "0.8rem", whiteSpace: "nowrap" }}>
                              {formatDateTime(r.lastActivityAt)}
                            </td>
                          </tr>
                        ))}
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
