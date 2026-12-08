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
  const [error, setError] = useState<string | null>(null);

  const loadDashboard = async () => {
    setLoading(true);
    setError(null);
    try {
      const overviewRes = await fetch("/api/overview", { cache: "no-store" });
      if (overviewRes.status === 401) {
        router.push("/login");
        return;
      }
      if (overviewRes.ok) {
        const overviewData = await overviewRes.json();
        setData(overviewData);
      } else {
        setError("Statistika ma'lumotlarini yuklashda xatolik.");
      }
    } catch {
      setError("Server bilan bog'lanishda xatolik yuz berdi.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!isReady) return;
    void loadDashboard();
  }, [isReady]);

  const liveSessions = data?.liveSessions || [];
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
                <div className="card-header">
                  <div>
                    <h3 className="card-title">⚡ Hozir Jonli Ishlayotgan Quizlar ({liveSessions.length} ta)</h3>
                    <p style={{ fontSize: "0.78rem", color: "var(--text-secondary)" }}>
                      Guruh va shaxsiy chatlarda ayni damda davom etayotgan yoki pauzadagi testlar
                    </p>
                  </div>
                </div>
                {liveSessions.length === 0 ? (
                  <div style={{ padding: "1.1rem 1.25rem", fontSize: "0.85rem", color: "var(--text-muted)" }}>
                    Hozirgi soniyada faol viktorina sessiyalari yo&apos;q.
                  </div>
                ) : (
                  <div className="table-responsive">
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>Muhit & Chat ID</th>
                          <th>Test</th>
                          <th>Holati</th>
                          <th>Jarayon</th>
                          <th>Qatnashuvchilar</th>
                        </tr>
                      </thead>
                      <tbody>
                        {liveSessions.map((s) => (
                          <tr key={s.sessionId}>
                            <td>
                              <span className="badge badge-next">
                                {s.chatId > 0 ? "👤 Shaxsiy" : "👥 Guruh"}
                              </span>{" "}
                              <code>{s.chatId}</code>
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
                                {s.status === "running" ? "▶️ Davom etmoqda" : "⏸ Pauzada"}
                              </span>
                            </td>
                            <td>
                              <b>
                                {s.currentQuestion} / {s.totalQuestions}
                              </b>
                              {s.pendingQueueCount > 0 ? ` (+${s.pendingQueueCount} navbatda)` : ""}
                            </td>
                            <td>{s.participantsCount} nafar</td>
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
    </div>
  );
}
