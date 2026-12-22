"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import Sidebar from "@/components/Sidebar";
import Header from "@/components/Header";
import StatCard from "@/components/StatCard";
import HealthBadge from "@/components/HealthBadge";
import SessionWarmupBanner from "@/components/SessionWarmupBanner";
import DashboardCharts, { DashboardChartsPayload } from "@/components/DashboardCharts";
import { DashboardSkeleton } from "@/components/Skeleton";
import { useToast } from "@/components/ToastProvider";
import {
  IconArrowRight,
  IconFlask,
  IconGraduation,
  IconRefresh,
  IconStop,
  IconTrophy,
  IconUnlock,
  IconUser,
  IconUsers,
} from "@/components/Icons";
import { useAdminSession } from "@/lib/useAdminSession";
import { getTrackUiMeta, KursTrackId } from "@/lib/kursMeta";

interface LiveSessionOverview {
  chatId: number;
  chatTitle?: string | null;
  sessionId: string;
  quizId: string;
  quizTitle: string;
  status: string;
  currentQuestion: number;
  totalQuestions: number;
  participantsCount: number;
  pendingQueueCount: number;
}

interface CourseCohortOverview {
  chatId: number;
  title: string;
  mode: string;
  trackId: KursTrackId;
  cohortLabel: string | null;
  unlockedCount: number | null;
  totalTrackLessons: number;
  memberCount: number | null;
  lastActivity: string;
}

interface DashboardData {
  stats: {
    groupsCount: number;
    usersCount: number;
    quizzesCount: number;
    resultsCount: number;
    cached: boolean;
  };
  liveSessions?: LiveSessionOverview[];
  courseCohorts?: CourseCohortOverview[];
  charts?: DashboardChartsPayload | null;
  kursCacheLoadedAt?: string | null;
  health?: any;
}

export default function DashboardPage() {
  const router = useRouter();
  const toast = useToast();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const {
    adminUser,
    sessionState,
    isReady,
    retryAttempt,
    maxRetries,
    retrySession,
  } = useAdminSession();
  const [loading, setLoading] = useState(true);
  const [data, setData] = useState<DashboardData | null>(null);
  const [liveSessions, setLiveSessions] = useState<LiveSessionOverview[]>([]);
  const [liveRefreshing, setLiveRefreshing] = useState(false);
  const [autoRefreshLive, setAutoRefreshLive] = useState(true);
  const [stopTarget, setStopTarget] = useState<LiveSessionOverview | null>(null);
  const [stoppingChatId, setStoppingChatId] = useState<number | null>(null);
  const [unlockingChatId, setUnlockingChatId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadLiveSessions = async (silent = false) => {
    if (!silent) setLiveRefreshing(true);
    try {
      const res = await fetch("/api/live-sessions", { cache: "no-store" });
      if (res.status === 401) {
        router.push("/login");
        return;
      }
      if (res.ok) {
        const json = await res.json().catch(() => null);
        if (json?.ok && Array.isArray(json.sessions)) {
          setLiveSessions(json.sessions);
        }
      }
    } catch {
      // silent fallback
    } finally {
      if (!silent) setLiveRefreshing(false);
    }
  };

  const loadDashboard = async (silent = false) => {
    if (!silent) setLoading(true);
    setError(null);
    try {
      const [overviewRes, liveRes] = await Promise.all([
        fetch("/api/overview", { cache: "no-store" }),
        fetch("/api/live-sessions", { cache: "no-store" }).catch(() => null),
      ]);
      if (overviewRes.status === 401) {
        router.push("/login");
        return;
      }
      if (overviewRes.ok) {
        const overviewData = await overviewRes.json();
        setData(overviewData);
        if (liveRes && liveRes.ok) {
          const liveJson = await liveRes.json().catch(() => null);
          if (liveJson?.ok && Array.isArray(liveJson.sessions)) {
            setLiveSessions(liveJson.sessions);
          } else {
            setLiveSessions(overviewData.liveSessions || []);
          }
        } else {
          setLiveSessions(overviewData.liveSessions || []);
        }
      } else {
        setError("Statistika ma'lumotlarini yuklashda xatolik.");
      }
    } catch {
      setError("Server bilan bog'lanishda xatolik yuz berdi.");
    } finally {
      if (!silent) setLoading(false);
    }
  };

  const handleConfirmStopLiveSession = async () => {
    if (!stopTarget) return;
    const target = stopTarget;
    setStoppingChatId(target.chatId);
    try {
      const res = await fetch(
        `/api/live-sessions/${encodeURIComponent(String(target.chatId))}/stop`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ sessionId: target.sessionId }),
        }
      );
      const json = await res.json().catch(() => null);
      if (res.ok && json?.ok) {
        toast.success(`«${target.quizTitle}» masofadan to‘xtatildi.`);
        setStopTarget(null);
        await loadLiveSessions(true);
      } else {
        toast.error(json?.message || "Testni to‘xtatishda xatolik yuz berdi.");
        setStopTarget(null);
      }
    } catch {
      toast.error("Server bilan bog‘lanishda xatolik yuz berdi.");
      setStopTarget(null);
    } finally {
      setStoppingChatId(null);
    }
  };

  const handleUnlockNextLesson = async (cohort: CourseCohortOverview) => {
    setUnlockingChatId(cohort.chatId);
    try {
      const res = await fetch(
        `/api/groups/${encodeURIComponent(String(cohort.chatId))}/unlock-next`,
        { method: "POST" }
      );
      const json = await res.json().catch(() => null);
      if (res.ok && json?.ok) {
        if (json.alreadyAllUnlocked) {
          toast.info(json.message || "Barcha darslar allaqachon ochiq.");
        } else {
          toast.success(
            `${cohort.title}: «${json.unlockedTitle}» ochildi (${json.unlockedCount}/${json.totalTrackLessons})`
          );
        }
        await loadDashboard(true);
      } else {
        toast.error(json?.message || "Keyingi darsni ochib bo‘lmadi.");
      }
    } catch {
      toast.error("Server bilan bog‘lanishda xatolik yuz berdi.");
    } finally {
      setUnlockingChatId(null);
    }
  };

  useEffect(() => {
    if (!isReady) return;
    void loadDashboard();
  }, [isReady]);

  useEffect(() => {
    if (!isReady || !autoRefreshLive) return;
    const timer = setInterval(() => {
      void loadLiveSessions(true);
    }, 10000);
    return () => clearInterval(timer);
  }, [isReady, autoRefreshLive]);

  const courseCohorts = data?.courseCohorts || [];

  return (
    <div className="app-layout">
      <Sidebar isOpen={sidebarOpen} onClose={() => setSidebarOpen(false)} />

      <div className="main-content">
        <Header
          title="Bosh sahifa"
          adminUser={adminUser}
          onMenuToggle={() => setSidebarOpen(!sidebarOpen)}
        />

        <main className="page-container">
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "flex-start",
              marginBottom: "1.5rem",
              flexWrap: "wrap",
              gap: "1rem",
            }}
          >
            <div>
              <h1 style={{ fontSize: "1.55rem", fontWeight: 800, letterSpacing: "-0.025em" }}>
                Xush kelibsiz{adminUser?.username ? `, ${adminUser.username.split("@")[0]}` : ""}!
              </h1>
              <p style={{ color: "var(--text-secondary)", fontSize: "0.875rem", marginTop: "2px" }}>
                JDA Kimyo Quiz akademiyasi va Telegram botining real vaqtdagi boshqaruv markazi
              </p>
              {data?.kursCacheLoadedAt && (
                <div style={{ fontSize: "0.74rem", color: "var(--text-muted)", marginTop: "4px" }}>
                  Kurs bazasi sinxronlangan: {new Date(data.kursCacheLoadedAt).toLocaleString("uz-UZ")}
                </div>
              )}
            </div>

            <div style={{ display: "flex", gap: "0.6rem", alignItems: "center", flexWrap: "wrap" }}>
              <button
                type="button"
                onClick={() => void loadDashboard(false)}
                className="btn btn-outline"
                style={{ fontSize: "0.8rem" }}
              >
                <IconRefresh size={14} />
                Yangilash
              </button>
              <HealthBadge />
            </div>
          </div>

          <SessionWarmupBanner
            sessionState={sessionState}
            retryAttempt={retryAttempt}
            maxRetries={maxRetries}
            onRetry={retrySession}
          />

          {error && <div className="alert alert-danger">{error}</div>}

          {loading ? (
            <DashboardSkeleton />
          ) : (
            <>
              {/* Asosiy KPI ko'rsatkichlari */}
              <div className="grid-cards">
                <StatCard
                  title="Faol Guruhlar"
                  value={data?.stats.groupsCount ?? 0}
                  icon={<IconUsers size={18} />}
                  tone="indigo"
                  description={`Kurs oqimlari: ${courseCohorts.length} ta faol guruh`}
                />
                <StatCard
                  title="Foydalanuvchilar"
                  value={data?.stats.usersCount ?? 0}
                  icon={<IconUser size={18} />}
                  tone="emerald"
                  description="Shaxsiy bot ochgan va test yechganlar"
                />
                <StatCard
                  title="Ommaviy Testlar"
                  value={data?.stats.quizzesCount ?? 0}
                  icon={<IconFlask size={18} />}
                  tone="purple"
                  description="Asosiy katalogdagi viktorinalar"
                />
                <StatCard
                  title="Yakunlangan Natijalar"
                  value={data?.stats.resultsCount ?? 0}
                  icon={<IconTrophy size={18} />}
                  tone="amber"
                  description={`Ayni damda jonli: ${liveSessions.length} ta sessiya`}
                />
              </div>

              {/* 14-kunlik grafik + Kurs o'zlashtirishi */}
              <DashboardCharts charts={data?.charts ?? null} />

              {/* Jonli ishlayotgan sessiyalar */}
              <div className="content-card">
                <div className="card-header">
                  <div>
                    <h3 className="card-title">
                      <span
                        className={`live-dot ${liveSessions.length === 0 ? "live-dot-green" : ""}`}
                      />
                      Jonli testlar ({liveSessions.length} ta)
                    </h3>
                    <p style={{ fontSize: "0.78rem", color: "var(--text-muted)", marginTop: "2px" }}>
                      Guruh va shaxsiy chatlarda hozir davom etayotgan yoki pauzadagi viktorinalar
                    </p>
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: "0.7rem", flexWrap: "wrap" }}>
                    <label
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: "0.38rem",
                        fontSize: "0.78rem",
                        color: "var(--text-secondary)",
                        cursor: "pointer",
                        fontWeight: 500,
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={autoRefreshLive}
                        onChange={(e) => setAutoRefreshLive(e.target.checked)}
                      />
                      Avto-yangilash (10s)
                    </label>
                    <button
                      type="button"
                      onClick={() => void loadLiveSessions(false)}
                      disabled={liveRefreshing}
                      className="btn btn-outline"
                      style={{ fontSize: "0.78rem", padding: "0.35rem 0.68rem" }}
                    >
                      <IconRefresh size={13} />
                      {liveRefreshing ? "Yuklanmoqda..." : "Yangilash"}
                    </button>
                  </div>
                </div>
                {liveSessions.length === 0 ? (
                  <div style={{ padding: "1.25rem 1.35rem", fontSize: "0.85rem", color: "var(--text-muted)" }}>
                    Hozirgi soniyada faol viktorina sessiyalari yo‘q.
                  </div>
                ) : (
                  <>
                  <div className="table-responsive desktop-table-only">
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>Muhit &amp; Chat</th>
                          <th>Test</th>
                          <th>Holati</th>
                          <th>Jarayon</th>
                          <th>Qatnashuvchilar</th>
                          <th>Amal</th>
                        </tr>
                      </thead>
                      <tbody>
                        {liveSessions.map((s) => (
                          <tr key={s.sessionId}>
                            <td>
                              <div style={{ display: "flex", alignItems: "center", gap: "0.45rem" }}>
                                <span className="badge badge-next">
                                  {s.chatId > 0 ? "Shaxsiy" : "Guruh"}
                                </span>
                                {s.chatTitle ? <b>{s.chatTitle}</b> : <code>{s.chatId}</code>}
                              </div>
                              {s.chatTitle && (
                                <div style={{ fontSize: "0.72rem", color: "var(--text-muted)", marginTop: "3px" }}>
                                  <code>{s.chatId}</code>
                                </div>
                              )}
                            </td>
                            <td>
                              <b>{s.quizTitle}</b>{" "}
                              <span style={{ fontSize: "0.75rem", color: "var(--text-muted)" }}>
                                <code>{s.quizId}</code>
                              </span>
                            </td>
                            <td>
                              <span
                                className={
                                  s.status === "running" ? "badge badge-success" : "badge badge-warning"
                                }
                              >
                                {s.status === "running"
                                  ? "Davom etmoqda"
                                  : s.status === "finishing"
                                  ? "Yakunlanmoqda"
                                  : "Pauzada"}
                              </span>
                            </td>
                            <td>
                              <b>
                                {s.currentQuestion} / {s.totalQuestions}
                              </b>
                              {s.pendingQueueCount > 0 ? ` (+${s.pendingQueueCount} navbatda)` : ""}
                            </td>
                            <td>{s.participantsCount} nafar</td>
                            <td>
                              <button
                                type="button"
                                disabled={stoppingChatId === s.chatId || s.status === "finishing"}
                                onClick={() => setStopTarget(s)}
                                className="btn btn-danger-outline"
                                style={{ fontSize: "0.75rem", padding: "0.3rem 0.65rem" }}
                              >
                                <IconStop size={13} />
                                {stoppingChatId === s.chatId ? "To‘xtatilmoqda..." : "To‘xtatish"}
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <div className="mobile-cards-only mobile-entity-list">
                    {liveSessions.map((s) => (
                      <div key={s.sessionId} className="mobile-entity-card">
                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: "0.5rem" }}>
                          <div style={{ minWidth: 0 }}>
                            <div style={{ fontWeight: 700, fontSize: "0.9rem" }}>{s.quizTitle}</div>
                            <div style={{ fontSize: "0.76rem", color: "var(--text-muted)", marginTop: "2px" }}>
                              {s.chatTitle || s.chatId} · <code>{s.quizId}</code>
                            </div>
                          </div>
                          <span className={s.status === "running" ? "badge badge-success" : "badge badge-warning"}>
                            {s.status === "running" ? "Jonli" : "Pauza"}
                          </span>
                        </div>
                        <div style={{ display: "flex", justifyContent: "space-between", fontSize: "0.8rem", color: "var(--text-secondary)" }}>
                          <span>Savol: <b>{s.currentQuestion}/{s.totalQuestions}</b></span>
                          <span>Qatnashchi: <b>{s.participantsCount}</b></span>
                        </div>
                        <button
                          type="button"
                          disabled={stoppingChatId === s.chatId || s.status === "finishing"}
                          onClick={() => setStopTarget(s)}
                          className="btn btn-danger-outline"
                          style={{ width: "100%", fontSize: "0.82rem" }}
                        >
                          <IconStop size={14} />
                          {stoppingChatId === s.chatId ? "To‘xtatilmoqda..." : "Testni to‘xtatish"}
                        </button>
                      </div>
                    ))}
                  </div>
                  </>
                )}
              </div>

              {/* Faol kurs oqimlari va +1 tezkor dars ochish */}
              <div className="content-card">
                <div className="card-header">
                  <div>
                    <h3 className="card-title">
                      <IconGraduation size={18} style={{ color: "var(--primary)" }} />
                      Faol Kurs Guruhlari va Oqimlari ({courseCohorts.length} ta)
                    </h3>
                    <p style={{ fontSize: "0.78rem", color: "var(--text-muted)", marginTop: "2px" }}>
                      Har bir kurs oqimidagi ochiq darslar soni va bir bosishda navbatdagi darsni (+1) ochish
                    </p>
                  </div>
                  <Link href="/groups" className="btn btn-outline" style={{ fontSize: "0.78rem" }}>
                    Barcha guruhlar <IconArrowRight size={14} />
                  </Link>
                </div>

                {courseCohorts.length === 0 ? (
                  <div style={{ padding: "1.25rem 1.35rem", fontSize: "0.85rem", color: "var(--text-muted)" }}>
                    Hozircha kurs rejimiga biriktirilgan faol guruhlar yo‘q.
                  </div>
                ) : (
                  <>
                  <div className="table-responsive desktop-table-only">
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>Guruh &amp; Oqim</th>
                          <th>Kurs Bo‘limi</th>
                          <th>Ochiq Darslar</th>
                          <th>A’zolar</th>
                          <th>Tezkor amallar</th>
                        </tr>
                      </thead>
                      <tbody>
                        {courseCohorts.map((c) => {
                          const meta = getTrackUiMeta(c.trackId);
                          const canUnlockMore =
                            c.unlockedCount !== null && c.unlockedCount < c.totalTrackLessons;
                          return (
                            <tr key={c.chatId}>
                              <td>
                                <div style={{ fontWeight: 700 }}>{c.title}</div>
                                <div style={{ fontSize: "0.74rem", color: "var(--text-muted)", marginTop: "2px" }}>
                                  {c.cohortLabel ? `${c.cohortLabel} · ` : ""}
                                  <code>{c.chatId}</code>
                                </div>
                              </td>
                              <td>
                                <span className="badge badge-next">{meta.shortTitle}</span>
                              </td>
                              <td>
                                {c.unlockedCount === null ? (
                                  <span className="badge badge-success">
                                    Barchasi ochiq ({c.totalTrackLessons} ta)
                                  </span>
                                ) : (
                                  <div style={{ display: "flex", flexDirection: "column", gap: "4px", minWidth: "120px" }}>
                                    <span style={{ fontSize: "0.78rem", fontWeight: 700 }}>
                                      {c.unlockedCount} / {c.totalTrackLessons} ta ochiq
                                    </span>
                                    <div className="progress-track" style={{ height: "6px" }}>
                                      <div
                                        className="progress-fill"
                                        style={{
                                          width: `${
                                            c.totalTrackLessons > 0
                                              ? Math.round((c.unlockedCount / c.totalTrackLessons) * 100)
                                              : 0
                                          }%`,
                                        }}
                                      />
                                    </div>
                                  </div>
                                )}
                              </td>
                              <td>{c.memberCount ?? "—"}</td>
                              <td>
                                <div style={{ display: "flex", gap: "0.45rem", flexWrap: "wrap" }}>
                                  {canUnlockMore && (
                                    <button
                                      type="button"
                                      disabled={unlockingChatId === c.chatId}
                                      onClick={() => void handleUnlockNextLesson(c)}
                                      className="btn btn-emerald"
                                      style={{ fontSize: "0.75rem", padding: "0.3rem 0.62rem" }}
                                      title="Navbatdagi yopiq darsni darhol ochish"
                                    >
                                      <IconUnlock size={13} />
                                      {unlockingChatId === c.chatId ? "Ochilmoqda..." : "+1 dars ochish"}
                                    </button>
                                  )}
                                  <Link
                                    href={`/kurs-analitika?trackId=${encodeURIComponent(c.trackId)}&chatId=${encodeURIComponent(String(c.chatId))}`}
                                    className="btn btn-primary"
                                    style={{ fontSize: "0.75rem", padding: "0.3rem 0.62rem" }}
                                  >
                                    Tahlil
                                  </Link>
                                  <Link
                                    href={`/results?chatId=${encodeURIComponent(String(c.chatId))}`}
                                    className="btn btn-outline"
                                    style={{ fontSize: "0.75rem", padding: "0.3rem 0.62rem" }}
                                  >
                                    Sessiyalar
                                  </Link>
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                  <div className="mobile-cards-only mobile-entity-list">
                    {courseCohorts.map((c) => {
                      const meta = getTrackUiMeta(c.trackId);
                      const canUnlockMore =
                        c.unlockedCount !== null && c.unlockedCount < c.totalTrackLessons;
                      const pct =
                        c.unlockedCount === null
                          ? 100
                          : c.totalTrackLessons > 0
                          ? Math.round((c.unlockedCount / c.totalTrackLessons) * 100)
                          : 0;
                      return (
                        <div key={c.chatId} className="mobile-entity-card">
                          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: "0.5rem" }}>
                            <div style={{ minWidth: 0 }}>
                              <div style={{ fontWeight: 700, fontSize: "0.92rem" }}>{c.title}</div>
                              <div style={{ fontSize: "0.74rem", color: "var(--text-muted)", marginTop: "2px" }}>
                                {c.cohortLabel ? `${c.cohortLabel} · ` : ""}
                                {c.memberCount ? `${c.memberCount} a’zo` : ""}
                              </div>
                            </div>
                            <span className="badge badge-next">{meta.shortTitle}</span>
                          </div>
                          <div>
                            <div style={{ display: "flex", justifyContent: "space-between", fontSize: "0.77rem", marginBottom: "4px" }}>
                              <span style={{ color: "var(--text-secondary)" }}>Ochiq darslar</span>
                              <b>
                                {c.unlockedCount === null
                                  ? `Barchasi (${c.totalTrackLessons} ta)`
                                  : `${c.unlockedCount} / ${c.totalTrackLessons} ta`}
                              </b>
                            </div>
                            <div className="progress-track" style={{ height: "6px" }}>
                              <div className="progress-fill" style={{ width: `${pct}%` }} />
                            </div>
                          </div>
                          <div className="mobile-entity-actions">
                            {canUnlockMore && (
                              <button
                                type="button"
                                disabled={unlockingChatId === c.chatId}
                                onClick={() => void handleUnlockNextLesson(c)}
                                className="btn btn-emerald"
                                style={{ fontSize: "0.78rem" }}
                              >
                                <IconUnlock size={14} />
                                {unlockingChatId === c.chatId ? "Ochilmoqda..." : "+1 dars"}
                              </button>
                            )}
                            <Link
                              href={`/kurs-analitika?trackId=${encodeURIComponent(c.trackId)}&chatId=${encodeURIComponent(String(c.chatId))}`}
                              className="btn btn-primary"
                              style={{ fontSize: "0.78rem" }}
                            >
                              Tahlil
                            </Link>
                            <Link
                              href={`/results?chatId=${encodeURIComponent(String(c.chatId))}`}
                              className="btn btn-outline"
                              style={{ fontSize: "0.78rem" }}
                            >
                              Sessiyalar
                            </Link>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                  </>
                )}
              </div>
            </>
          )}
        </main>
      </div>

      {/* Jonli testni to'xtatishni tasdiqlash modali */}
      {stopTarget && (
        <div
          style={{
            position: "fixed",
            inset: 0,
            background: "rgba(15, 23, 42, 0.45)",
            backdropFilter: "blur(3px)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            zIndex: 1000,
            padding: "1rem",
          }}
        >
          <div
            style={{
              background: "#ffffff",
              border: "1px solid var(--border-color)",
              borderRadius: "var(--radius-lg)",
              maxWidth: "430px",
              width: "100%",
              padding: "1.5rem",
              boxShadow: "var(--shadow-lg)",
            }}
          >
            <h3 style={{ fontSize: "1.1rem", fontWeight: 700, marginBottom: "0.6rem" }}>
              Jonli testni to‘xtatish
            </h3>
            <p style={{ color: "var(--text-secondary)", fontSize: "0.87rem", lineHeight: 1.55, marginBottom: "1.3rem" }}>
              <b>{stopTarget.quizTitle}</b> (
              {stopTarget.chatTitle ? `${stopTarget.chatTitle}, ` : ""}
              <code>{stopTarget.chatId}</code>) sessiyasini masofadan to‘xtatmoqchimisiz?
              Chatga to‘xtatilganligi haqida xabar yuboriladi.
            </p>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: "0.65rem" }}>
              <button
                type="button"
                disabled={stoppingChatId !== null}
                onClick={() => setStopTarget(null)}
                className="btn btn-outline"
              >
                Bekor qilish
              </button>
              <button
                type="button"
                disabled={stoppingChatId !== null}
                onClick={() => void handleConfirmStopLiveSession()}
                className="btn btn-primary"
                style={{ background: "var(--danger)" }}
              >
                {stoppingChatId !== null ? "To‘xtatilmoqda..." : "Ha, to‘xtatilsin"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
