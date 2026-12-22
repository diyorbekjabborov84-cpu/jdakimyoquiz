"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import Sidebar from "@/components/Sidebar";
import Header from "@/components/Header";
import StatCard from "@/components/StatCard";
import HealthBadge from "@/components/HealthBadge";
import SessionWarmupBanner from "@/components/SessionWarmupBanner";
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
  kursCacheLoadedAt?: string | null;
  health?: any;
}

export default function DashboardPage() {
  const router = useRouter();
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
  const [liveFeedback, setLiveFeedback] = useState<string | null>(null);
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

  const loadDashboard = async () => {
    setLoading(true);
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
      setLoading(false);
    }
  };

  const handleConfirmStopLiveSession = async () => {
    if (!stopTarget) return;
    const target = stopTarget;
    setStoppingChatId(target.chatId);
    setLiveFeedback(null);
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
        setLiveFeedback(
          `🛑 «${target.quizTitle}» (${target.chatTitle || target.chatId}) masofadan to'xtatildi.`
        );
        setStopTarget(null);
        await loadLiveSessions(true);
      } else {
        setError(json?.message || "Testni to'xtatishda xatolik yuz berdi.");
        setStopTarget(null);
      }
    } catch {
      setError("Server bilan bog'lanishda xatolik yuz berdi.");
      setStopTarget(null);
    } finally {
      setStoppingChatId(null);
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
              alignItems: "center",
              marginBottom: "1.5rem",
              flexWrap: "wrap",
              gap: "1rem",
            }}
          >
            <div>
              <h1 style={{ fontSize: "1.5rem", fontWeight: 700 }}>
                Xush kelibsiz{adminUser?.username ? `, @${adminUser.username}` : ""}!
              </h1>
              <p style={{ color: "var(--text-secondary)", fontSize: "0.875rem" }}>
                JDA Kimyo Quiz Telegram botining real vaqtdagi ko&apos;p oqimli boshqaruv markazi
              </p>
              {data?.kursCacheLoadedAt && (
                <div style={{ fontSize: "0.75rem", color: "var(--text-muted)", marginTop: "4px" }}>
                  📚 Kurs bazasi kesh vaqti: {new Date(data.kursCacheLoadedAt).toLocaleString("uz-UZ")}
                </div>
              )}
            </div>

            <div style={{ display: "flex", gap: "0.6rem", alignItems: "center" }}>
              <button type="button" onClick={loadDashboard} className="btn btn-outline" style={{ fontSize: "0.8rem" }}>
                🔄 Yangilash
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
            <div style={{ textAlign: "center", padding: "3rem", color: "var(--text-secondary)" }}>
              ⏳ Ma&apos;lumotlar yuklanmoqda...
            </div>
          ) : (
            <>
              {/* Asosiy KPI ko'rsatkichlari */}
              <div className="grid-cards">
                <StatCard
                  title="Faol Guruhlar"
                  value={data?.stats.groupsCount ?? 0}
                  icon="👥"
                  description={`Kurs oqimlari: ${courseCohorts.length} ta`}
                />
                <StatCard
                  title="Ma'lum Foydalanuvchilar"
                  value={data?.stats.usersCount ?? 0}
                  icon="👤"
                  description="Shaxsiy chat ochgan va quiz yechgan a'zolar"
                />
                <StatCard
                  title="Ommaviy Quizlar"
                  value={data?.stats.quizzesCount ?? 0}
                  icon="🧪"
                  description="Asosiy katalogdagi viktorinalar"
                />
                <StatCard
                  title="Yakunlangan Sessiyalar"
                  value={data?.stats.resultsCount ?? 0}
                  icon="🏆"
                  description={`Hozir jonli ishlayotgan: ${liveSessions.length} ta`}
                />
              </div>

              {/* Jonli ishlayotgan sessiyalar */}
              <div className="content-card">
                <div className="card-header" style={{ flexWrap: "wrap", gap: "0.75rem" }}>
                  <div>
                    <h3 className="card-title">🔴 Jonli testlar ({liveSessions.length} ta)</h3>
                    <p style={{ fontSize: "0.78rem", color: "var(--text-secondary)" }}>
                      Guruh va shaxsiy chatlarda ayni damda davom etayotgan yoki pauzadagi testlar (masofadan to&apos;xtatish bilan)
                    </p>
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: "0.6rem", flexWrap: "wrap" }}>
                    <label style={{ display: "inline-flex", alignItems: "center", gap: "0.35rem", fontSize: "0.78rem", color: "var(--text-secondary)", cursor: "pointer" }}>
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
                      style={{ fontSize: "0.78rem", padding: "0.3rem 0.65rem" }}
                    >
                      {liveRefreshing ? "⏳..." : "🔄 Yangilash"}
                    </button>
                  </div>
                </div>
                {liveFeedback && (
                  <div className="alert alert-info" style={{ margin: "0.75rem 1.25rem 0" }}>
                    {liveFeedback}
                  </div>
                )}
                {liveSessions.length === 0 ? (
                  <div style={{ padding: "1.1rem 1.25rem", fontSize: "0.85rem", color: "var(--text-muted)" }}>
                    Hozirgi soniyada faol viktorina sessiyalari yo&apos;q.
                  </div>
                ) : (
                  <div className="table-responsive">
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>Muhit & Chat</th>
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
                              <div>
                                <span className="badge badge-next">
                                  {s.chatId > 0 ? "👤 Shaxsiy" : "👥 Guruh"}
                                </span>{" "}
                                {s.chatTitle ? <b>{s.chatTitle}</b> : <code>{s.chatId}</code>}
                              </div>
                              {s.chatTitle && (
                                <div style={{ fontSize: "0.72rem", color: "var(--text-muted)", marginTop: "2px" }}>
                                  <code>{s.chatId}</code>
                                </div>
                              )}
                            </td>
                            <td>
                              <b>{s.quizTitle}</b>{" "}
                              <span style={{ fontSize: "0.75rem", color: "var(--text-muted)" }}>
                                (<code>{s.quizId}</code>)
                              </span>
                            </td>
                            <td>
                              <span
                                className={
                                  s.status === "running" ? "badge badge-success" : "badge badge-warning"
                                }
                              >
                                {s.status === "running"
                                  ? "▶️ Davom etmoqda"
                                  : s.status === "finishing"
                                  ? "🏁 Yakunlanmoqda"
                                  : "⏸ Pauzada"}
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
                                className="btn btn-outline"
                                style={{
                                  fontSize: "0.74rem",
                                  padding: "0.26rem 0.6rem",
                                  borderColor: "#ef4444",
                                  color: "#f87171",
                                }}
                              >
                                {stoppingChatId === s.chatId ? "⏳..." : "🛑 To‘xtatish"}
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              {/* Faol kurs oqimlari va ochiq darslar */}
              <div className="content-card">
                <div className="card-header">
                  <div>
                    <h3 className="card-title">🎓 Faol Kurs Guruhlari va Oqimlari ({courseCohorts.length} ta)</h3>
                    <p style={{ fontSize: "0.78rem", color: "var(--text-secondary)" }}>
                      Har bir kurs guruhida qancha dars testi ochilganligi va oqim analitikasiga tezkor o&apos;tish
                    </p>
                  </div>
                  <Link href="/groups" className="btn btn-outline" style={{ fontSize: "0.78rem" }}>
                    🔓 Ochiq darslarni sozlash →
                  </Link>
                </div>

                {courseCohorts.length === 0 ? (
                  <div style={{ padding: "1.1rem 1.25rem", fontSize: "0.85rem", color: "var(--text-muted)" }}>
                    Hozircha kurs rejimiga biriktirilgan faol guruhlar yo&apos;q.
                  </div>
                ) : (
                  <div className="table-responsive">
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>Guruh & Oqim</th>
                          <th>Kurs Bo&apos;limi</th>
                          <th>Ochiq Testlar</th>
                          <th>A&apos;zolar</th>
                          <th>Tahlil</th>
                        </tr>
                      </thead>
                      <tbody>
                        {courseCohorts.map((c) => {
                          const meta = getTrackUiMeta(c.trackId);
                          return (
                            <tr key={c.chatId}>
                              <td>
                                <div style={{ fontWeight: 600 }}>{c.title}</div>
                                <div style={{ fontSize: "0.73rem", color: "var(--text-muted)" }}>
                                  {c.cohortLabel ? `🏷 ${c.cohortLabel} · ` : ""}
                                  <code>{c.chatId}</code>
                                </div>
                              </td>
                              <td>
                                <span className="badge badge-next">
                                  {meta.icon} {meta.shortTitle}
                                </span>
                              </td>
                              <td>
                                {c.unlockedCount === null ? (
                                  <span className="badge badge-success">
                                    🔓 Barchasi ochiq ({c.totalTrackLessons} ta)
                                  </span>
                                ) : (
                                  <span className="badge badge-warning">
                                    🎯 {c.unlockedCount} / {c.totalTrackLessons} ta ochiq
                                  </span>
                                )}
                              </td>
                              <td>{c.memberCount ?? "—"}</td>
                              <td>
                                <div style={{ display: "flex", gap: "0.4rem", flexWrap: "wrap" }}>
                                  <Link
                                    href={`/kurs-analitika?trackId=${encodeURIComponent(c.trackId)}&chatId=${encodeURIComponent(String(c.chatId))}`}
                                    className="btn btn-primary"
                                    style={{ fontSize: "0.74rem", padding: "0.26rem 0.55rem" }}
                                  >
                                    📈 Oqim tahlili
                                  </Link>
                                  <Link
                                    href={`/results?chatId=${encodeURIComponent(String(c.chatId))}`}
                                    className="btn btn-outline"
                                    style={{ fontSize: "0.74rem", padding: "0.26rem 0.55rem" }}
                                  >
                                    🏆 Sessiyalar
                                  </Link>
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

              {/* Tezkor havolalar */}
              <div className="content-card">
                <div className="card-header">
                  <h3 className="card-title">🚀 Barcha Boshqaruv Bo&apos;limlari</h3>
                </div>
                <div style={{ padding: "1.25rem", display: "flex", gap: "0.85rem", flexWrap: "wrap" }}>
                  <Link href="/groups" className="btn btn-primary">
                    👥 Guruhlar & Ochiq testlar
                  </Link>
                  <Link href="/kurs-testlari" className="btn btn-outline">
                    📚 Kurs testlari
                  </Link>
                  <Link href="/quizzes" className="btn btn-outline">
                    🧪 Ommaviy quizlar katalogi
                  </Link>
                  <Link href="/kurs-analitika" className="btn btn-outline">
                    📈 Kurs analitikasi & CSV
                  </Link>
                  <Link href="/results" className="btn btn-outline">
                    🏆 Natijalar & Reyting
                  </Link>
                  <Link href="/kurs-ishtirokchilari" className="btn btn-outline">
                    🎓 Kurs ishtirokchilari
                  </Link>
                  <Link href="/broadcast" className="btn btn-outline">
                    📢 Umumiy xabarnoma
                  </Link>
                  <Link href="/users" className="btn btn-outline">
                    👤 Foydalanuvchilar
                  </Link>
                  <Link href="/settings" className="btn btn-outline">
                    ⚙️ Sozlamalar & Audit
                  </Link>
                </div>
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
            background: "rgba(0,0,0,0.7)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            zIndex: 1000,
            padding: "1rem",
          }}
        >
          <div
            style={{
              background: "var(--bg-secondary)",
              border: "1px solid var(--border-color)",
              borderRadius: "var(--radius-md)",
              maxWidth: "430px",
              width: "100%",
              padding: "1.4rem",
              boxShadow: "0 10px 25px rgba(0,0,0,0.5)",
            }}
          >
            <h3 style={{ fontSize: "1.1rem", fontWeight: 700, marginBottom: "0.65rem" }}>
              🛑 Jonli testni to&apos;xtatish
            </h3>
            <p style={{ color: "var(--text-secondary)", fontSize: "0.875rem", lineHeight: 1.5, marginBottom: "1.2rem" }}>
              <b>{stopTarget.quizTitle}</b> (
              {stopTarget.chatTitle ? `${stopTarget.chatTitle}, ` : ""}
              <code>{stopTarget.chatId}</code>) sessiyasini masofadan to&apos;xtatmoqchimisiz?
              Chatga to&apos;xtatilganligi haqida xabar yuboriladi.
            </p>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: "0.7rem" }}>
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
                style={{ background: "#ef4444" }}
              >
                {stoppingChatId !== null ? "⏳ To'xtatilmoqda..." : "Ha, to'xtatilsin"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
