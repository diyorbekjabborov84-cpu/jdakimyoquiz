"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import Sidebar from "@/components/Sidebar";
import Header from "@/components/Header";
import SessionWarmupBanner from "@/components/SessionWarmupBanner";
import { useAdminSession } from "@/lib/useAdminSession";
import { getTrackUiMeta, KURS_TRACKS_UI, ResultScope, ResultTrackId } from "@/lib/kursMeta";

interface QuizSessionItem {
  sessionId: string;
  chatId: number;
  scope?: ResultScope;
  trackId?: ResultTrackId;
  tur?: string | null;
  groupTitle?: string;
  quizId: string;
  quizTitle: string;
  totalQuestions: number;
  participantsCount: number;
  winner?: {
    name: string;
    username: string | null;
    score: number;
  } | null;
  status: string;
  createdAt: string;
}

interface LeaderboardEntry {
  rank: number;
  userId: number;
  name: string;
  username: string | null;
  score: number;
  totalQuestions: number;
  totalTimeSeconds: number;
  accuracy: number;
  passed?: boolean;
}

export default function ResultsPage() {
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

  const [sessions, setSessions] = useState<QuizSessionItem[]>([]);
  const [scopeCounts, setScopeCounts] = useState({ all: 0, group: 0, private: 0 });
  const [quizzes, setQuizzes] = useState<Array<{ id: string; title: string }>>([]);
  const [groupOptions, setGroupOptions] = useState<
    Array<{ chatId: number; title: string; cohortLabel?: string | null; mode?: string }>
  >([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Filtrlar
  const [selectedScope, setSelectedScope] = useState<"all" | ResultScope>("all");
  const [selectedTrackId, setSelectedTrackId] = useState<"all" | ResultTrackId>("all");
  const [selectedQuizId, setSelectedQuizId] = useState("all");
  const [chatIdFilter, setChatIdFilter] = useState("");
  const [userIdFilter, setUserIdFilter] = useState("");

  // Sessiya reytingi modali
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(null);
  const [selectedSessionTitle, setSelectedSessionTitle] = useState<string>("");
  const [selectedSessionMeta, setSelectedSessionMeta] = useState<Partial<QuizSessionItem> | null>(null);
  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>([]);
  const [loadingLeaderboard, setLoadingLeaderboard] = useState(false);
  const [leaderboardError, setLeaderboardError] = useState<string | null>(null);

  const abortControllerRef = useRef<AbortController | null>(null);
  const fetchSeqRef = useRef<number>(0);

  useEffect(() => {
    return () => {
      fetchSeqRef.current++;
      abortControllerRef.current?.abort();
    };
  }, []);

  const fetchResults = async (overrides?: {
    scope?: "all" | ResultScope;
    trackId?: "all" | ResultTrackId;
    quizId?: string;
    chatId?: string;
    userId?: string;
  }) => {
    const seq = ++fetchSeqRef.current;
    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;
    let timedOut = false;
    const timeoutId = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, 15000);

    setLoading(true);
    setError(null);
    try {
      const sc = overrides?.scope ?? selectedScope;
      const tr = overrides?.trackId ?? selectedTrackId;
      const q = overrides?.quizId ?? selectedQuizId;
      const c = overrides?.chatId ?? chatIdFilter;
      const u = overrides?.userId ?? userIdFilter;

      const params = new URLSearchParams();
      if (sc && sc !== "all") params.set("scope", sc);
      if (tr && tr !== "all") params.set("trackId", tr);
      if (q && q !== "all") params.set("quizId", q);
      if (c && c.trim()) params.set("chatId", c.trim());
      if (u && u.trim()) params.set("userId", u.trim());

      const res = await fetch(`/api/results?${params.toString()}`, {
        signal: controller.signal,
      });
      if (res.status === 401) {
        if (seq === fetchSeqRef.current) {
          router.push("/login");
        }
        return;
      }
      const data = await res.json().catch(() => null);
      if (seq !== fetchSeqRef.current) return;

      if (res.ok && data?.ok) {
        setSessions(data.sessions || []);
        if (data.scopeCounts) {
          setScopeCounts(data.scopeCounts);
        }
        if (data.quizzes && data.quizzes.length > 0) {
          setQuizzes(data.quizzes);
        }
      } else {
        setError(data?.message || "Natijalarni yuklashda xatolik yuz berdi.");
      }
    } catch (err: any) {
      if (seq !== fetchSeqRef.current) return;
      if (err?.name === "AbortError" && !timedOut) return;
      setError(
        timedOut
          ? "So'rov vaqti tugadi. Qaytadan urinib ko'ring."
          : "Server bilan bog'lanishda xatolik yuz berdi."
      );
    } finally {
      clearTimeout(timeoutId);
      if (seq === fetchSeqRef.current) {
        setLoading(false);
      }
    }
  };

  useEffect(() => {
    if (!isReady) return;
    fetch("/api/groups?limit=100")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d?.ok && Array.isArray(d.groups)) {
          setGroupOptions(
            d.groups.filter((g: any) => Number(g.chatId) < 0 && g.mode !== "ochiq_emas")
          );
        }
      })
      .catch(() => {});

    if (typeof window !== "undefined") {
      const sp = new URLSearchParams(window.location.search);
      const qScope = sp.get("scope");
      const qTrack = sp.get("trackId");
      const qQuiz = sp.get("quizId");
      const qChat = sp.get("chatId");
      const qUser = sp.get("userId");

      if (qScope || qTrack || qQuiz || qChat || qUser) {
        const nextScope: "all" | ResultScope =
          qScope === "private" || qScope === "group" ? qScope : "all";
        const nextTrack: "all" | ResultTrackId =
          qTrack === "k0_ch1" || qTrack === "k0_ch2" || qTrack === "org_0" || qTrack === "asosiy"
            ? qTrack
            : "all";
        const nextQuiz = qQuiz && qQuiz.trim() ? qQuiz.trim() : "all";
        const nextChat = qChat && qChat.trim() ? qChat.trim() : "";
        const nextUser = qUser && qUser.trim() ? qUser.trim() : "";

        setSelectedScope(nextScope);
        setSelectedTrackId(nextTrack);
        setSelectedQuizId(nextQuiz);
        setChatIdFilter(nextChat);
        setUserIdFilter(nextUser);
        void fetchResults({
          scope: nextScope,
          trackId: nextTrack,
          quizId: nextQuiz,
          chatId: nextChat,
          userId: nextUser,
        });
        return;
      }
    }
    void fetchResults();
  }, [isReady]);

  useEffect(() => {
    if (!selectedSessionId) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setSelectedSessionId(null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selectedSessionId]);

  const handleOpenLeaderboard = async (session: QuizSessionItem) => {
    setSelectedSessionId(session.sessionId);
    setSelectedSessionTitle(`${session.groupTitle || `Chat ${session.chatId}`} — ${session.quizTitle}`);
    setSelectedSessionMeta(session);
    setLeaderboard([]);
    setLeaderboardError(null);
    setLoadingLeaderboard(true);

    try {
      const res = await fetch(`/api/results/${encodeURIComponent(session.sessionId)}`, {
        signal: AbortSignal.timeout(12000),
      });
      if (res.status === 401) {
        router.push("/login");
        return;
      }
      const data = await res.json().catch(() => null);
      if (res.ok && data?.ok) {
        setLeaderboard(data.leaderboard || []);
        if (data.sessionInfo) {
          setSelectedSessionMeta(data.sessionInfo);
        }
      } else {
        setLeaderboardError(data?.message || "Sessiya reytingini yuklashda xatolik yuz berdi.");
      }
    } catch {
      setLeaderboardError("Server bilan bog'lanishda xatolik yuz berdi.");
    } finally {
      setLoadingLeaderboard(false);
    }
  };

  const hasActiveFilters =
    selectedScope !== "all" ||
    selectedTrackId !== "all" ||
    selectedQuizId !== "all" ||
    chatIdFilter.trim() !== "" ||
    userIdFilter.trim() !== "";

  const handleResetFilters = () => {
    setSelectedScope("all");
    setSelectedTrackId("all");
    setSelectedQuizId("all");
    setChatIdFilter("");
    setUserIdFilter("");
    void fetchResults({
      scope: "all",
      trackId: "all",
      quizId: "all",
      chatId: "",
      userId: "",
    });
  };

  return (
    <div className="app-layout">
      <Sidebar isOpen={sidebarOpen} onClose={() => setSidebarOpen(false)} />

      <div className="main-content">
        <Header
          title="Natijalar & Reyting Tahlili"
          adminUser={adminUser}
          onMenuToggle={() => setSidebarOpen(!sidebarOpen)}
        />

        <main className="page-container">
          <SessionWarmupBanner
            sessionState={sessionState}
            retryAttempt={retryAttempt}
            maxRetries={maxRetries}
            onRetry={retrySession}
          />
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "1rem", marginBottom: "1.5rem" }}>
            <div>
              <h1 style={{ fontSize: "1.5rem", fontWeight: 700 }}>🏆 O&apos;tkazilgan Quizlar & Natijalar</h1>
              <p style={{ color: "var(--text-secondary)", fontSize: "0.875rem" }}>
                Guruh va shaxsiy chatlarda yechilgan barcha kurs hamda asosiy test natijalari
              </p>
            </div>
            <Link href="/kurs-analitika" className="btn btn-outline">
              📈 Kurs analitikasi & CSV eksport
            </Link>
          </div>

          {error && <div className="alert alert-danger" style={{ marginBottom: "1.5rem" }}>{error}</div>}

          {/* Filtrlar paneli */}
          <div className="content-card">
            <div className="card-header">
              <h3 className="card-title">🔍 Muhit, Bo&apos;lim va Qidiruv Filtrlari</h3>
              <button
                type="button"
                onClick={() => fetchResults()}
                className="btn btn-outline"
                style={{ fontSize: "0.8rem", padding: "0.35rem 0.75rem" }}
              >
                🔄 Yangilash
              </button>
            </div>

            {/* Muhit tablari: Barchasi / Guruhlar / Shaxsiy */}
            <div className="filter-strip">
              <span style={{ fontSize: "0.8rem", color: "var(--text-secondary)" }}>Muhit:</span>
              <button
                type="button"
                onClick={() => {
                  setSelectedScope("all");
                  void fetchResults({ scope: "all" });
                }}
                className={`btn ${selectedScope === "all" ? "btn-primary" : "btn-outline"}`}
                style={{ fontSize: "0.8rem", padding: "0.35rem 0.8rem" }}
              >
                📊 Barchasi ({scopeCounts.all})
              </button>
              <button
                type="button"
                onClick={() => {
                  setSelectedScope("group");
                  void fetchResults({ scope: "group" });
                }}
                className={`btn ${selectedScope === "group" ? "btn-primary" : "btn-outline"}`}
                style={{ fontSize: "0.8rem", padding: "0.35rem 0.8rem" }}
              >
                👥 Guruhlar ({scopeCounts.group})
              </button>
              <button
                type="button"
                onClick={() => {
                  setSelectedScope("private");
                  void fetchResults({ scope: "private" });
                }}
                className={`btn ${selectedScope === "private" ? "btn-primary" : "btn-outline"}`}
                style={{ fontSize: "0.8rem", padding: "0.35rem 0.8rem" }}
              >
                👤 Shaxsiy ({scopeCounts.private})
              </button>
            </div>

            <div style={{ padding: "1.25rem", display: "flex", gap: "1rem", flexWrap: "wrap", alignItems: "flex-end" }}>
              {/* Bo'lim filter */}
              <div style={{ minWidth: "190px", flex: "1 1 190px" }}>
                <label className="form-label" htmlFor="resTrackFilter">
                  Kurs / Bo&apos;lim:
                </label>
                <select
                  id="resTrackFilter"
                  value={selectedTrackId}
                  onChange={(e) => {
                    const nextTrack = e.target.value as "all" | ResultTrackId;
                    setSelectedTrackId(nextTrack);
                    void fetchResults({ trackId: nextTrack });
                  }}
                  className="form-input"
                >
                  <option value="all">Barcha bo&apos;limlar</option>
                  {KURS_TRACKS_UI.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.icon} {t.title}
                    </option>
                  ))}
                  <option value="asosiy">🟢 Asosiy umumiy quizlar</option>
                </select>
              </div>

              {/* Test bo'yicha filter */}
              <div style={{ minWidth: "210px", flex: "1.2 1 210px" }}>
                <label className="form-label" htmlFor="resQuizFilter">
                  Test bo&apos;yicha:
                </label>
                <select
                  id="resQuizFilter"
                  value={selectedQuizId}
                  onChange={(e) => {
                    setSelectedQuizId(e.target.value);
                    void fetchResults({ quizId: e.target.value });
                  }}
                  className="form-input"
                >
                  <option value="all">Barcha testlar ({quizzes.length})</option>
                  {selectedQuizId !== "all" && !quizzes.some((q) => q.id === selectedQuizId) && (
                    <option value={selectedQuizId}>{selectedQuizId}</option>
                  )}
                  {quizzes.map((q) => (
                    <option key={q.id} value={q.id}>
                      {q.id}: {q.title}
                    </option>
                  ))}
                </select>
              </div>

              {/* User ID bo'yicha filter */}
              <div style={{ minWidth: "150px", flex: "0.8 1 150px" }}>
                <label className="form-label" htmlFor="resUserFilter">
                  Talaba User ID:
                </label>
                <input
                  id="resUserFilter"
                  type="text"
                  placeholder="Masalan: 7001"
                  value={userIdFilter}
                  onChange={(e) => setUserIdFilter(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void fetchResults();
                  }}
                  className="form-input"
                />
              </div>

              {/* Guruh / Oqim bo'yicha tez tanlash */}
              {groupOptions.length > 0 && (
                <div style={{ minWidth: "210px", flex: "1 1 210px" }}>
                  <label className="form-label" htmlFor="resGroupSelect">
                    Guruh / Oqim tanlash:
                  </label>
                  <select
                    id="resGroupSelect"
                    className="form-input"
                    value={groupOptions.some((g) => String(g.chatId) === chatIdFilter.trim()) ? chatIdFilter.trim() : ""}
                    onChange={(e) => {
                      const val = e.target.value;
                      setChatIdFilter(val);
                      void fetchResults({ chatId: val });
                    }}
                  >
                    <option value="">Barcha guruhlar</option>
                    {groupOptions.map((g) => (
                      <option key={g.chatId} value={String(g.chatId)}>
                        {g.title} {g.cohortLabel ? `(${g.cohortLabel})` : ""}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {/* Chat ID bo'yicha filter */}
              <div style={{ minWidth: "160px", flex: "0.9 1 160px" }}>
                <label className="form-label" htmlFor="resChatFilter">
                  Chat ID:
                </label>
                <input
                  id="resChatFilter"
                  type="text"
                  placeholder="-100... yoki user ID"
                  value={chatIdFilter}
                  onChange={(e) => setChatIdFilter(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void fetchResults();
                  }}
                  className="form-input"
                />
              </div>

              <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
                <button
                  type="button"
                  onClick={() => fetchResults()}
                  className="btn btn-primary"
                  style={{ height: "40px" }}
                >
                  Qidirish
                </button>
                {hasActiveFilters && (
                  <button
                    type="button"
                    onClick={handleResetFilters}
                    className="btn btn-outline"
                    style={{ height: "40px" }}
                  >
                    ✖ Tozalash
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* O'tkazilgan quizlar ro'yxati */}
          <div className="content-card">
            <div className="card-header">
              <h3 className="card-title">📊 Natijalar Ro&apos;yxati ({sessions.length})</h3>
            </div>
            <div className="table-responsive">
              {loading ? (
                <div style={{ padding: "3rem", textAlign: "center", color: "var(--text-muted)" }}>
                  ⏳ Natijalar yuklanmoqda...
                </div>
              ) : sessions.length === 0 ? (
                <div style={{ padding: "3rem", textAlign: "center", color: "var(--text-muted)" }}>
                  Tanlangan filtr bo&apos;yicha quiz sessiyalari topilmadi.
                </div>
              ) : (
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Sana va Vaqt</th>
                      <th>Muhit & Chat</th>
                      <th>Bo&apos;lim & Quiz</th>
                      <th>Savollar</th>
                      <th>Qatnashuvchilar</th>
                      <th>1-o&apos;rin / Natija</th>
                      <th>Harakat</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sessions.map((sess) => {
                      const isPrivate = sess.scope === "private" || sess.chatId > 0;
                      const trMeta = getTrackUiMeta(sess.trackId || "asosiy");
                      const pct =
                        sess.winner && sess.totalQuestions > 0
                          ? Math.round((sess.winner.score / sess.totalQuestions) * 100)
                          : null;
                      return (
                        <tr key={sess.sessionId}>
                          <td style={{ fontSize: "0.8rem", whiteSpace: "nowrap" }}>
                            {new Date(sess.createdAt).toLocaleString("uz-UZ")}
                          </td>
                          <td>
                            <div style={{ display: "flex", alignItems: "center", gap: "0.4rem", marginBottom: "2px" }}>
                              <span className={isPrivate ? "badge badge-next" : "badge badge-success"} style={{ textTransform: "none" }}>
                                {isPrivate ? "👤 Shaxsiy" : "👥 Guruh"}
                              </span>
                            </div>
                            {isPrivate ? (
                              <Link
                                href={`/kurs-ishtirokchilari/${encodeURIComponent(String(sess.chatId))}`}
                                style={{ fontWeight: 600, color: "#4f46e5", textDecoration: "underline" }}
                              >
                                {sess.groupTitle || `Shaxsiy (${sess.chatId})`}
                              </Link>
                            ) : (
                              <div style={{ fontWeight: 600 }}>{sess.groupTitle || `Guruh ${sess.chatId}`}</div>
                            )}
                            <div style={{ fontSize: "0.72rem", color: "var(--text-muted)" }}>ID: {sess.chatId}</div>
                          </td>
                          <td>
                            <div style={{ display: "flex", gap: "0.35rem", flexWrap: "wrap", marginBottom: "2px" }}>
                              <span className="badge badge-next" style={{ fontSize: "0.7rem" }}>
                                {trMeta.icon} {trMeta.shortTitle}
                              </span>
                              <span className="badge badge-warning" style={{ fontSize: "0.7rem", textTransform: "none" }}>
                                {sess.quizId}
                              </span>
                            </div>
                            <div style={{ fontSize: "0.82rem" }}>{sess.quizTitle}</div>
                          </td>
                          <td>{sess.totalQuestions} ta</td>
                          <td>
                            <b style={{ color: "#38bdf8" }}>{sess.participantsCount}</b> nafar
                          </td>
                          <td>
                            {sess.winner ? (
                              <div>
                                <span>{isPrivate ? "📝" : "🥇"} <b>{sess.winner.name}</b></span>{" "}
                                <span style={{ color: "var(--success)", fontWeight: 600 }}>
                                  ({sess.winner.score}/{sess.totalQuestions}{pct !== null ? ` · ${pct}%` : ""})
                                </span>
                              </div>
                            ) : (
                              <span style={{ color: "var(--text-muted)" }}>—</span>
                            )}
                          </td>
                          <td>
                            <button
                              type="button"
                              onClick={() => handleOpenLeaderboard(sess)}
                              className="btn btn-outline"
                              style={{ padding: "0.35rem 0.75rem", fontSize: "0.8rem" }}
                            >
                              📈 Reyting
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </main>
      </div>

      {/* Sessiya reytingi modali */}
      {selectedSessionId && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(15, 23, 42, 0.45)", backdropFilter: "blur(3px)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 1000, padding: "0.75rem" }}>
          <div style={{ background: "#ffffff", border: "1px solid var(--border-color)", borderRadius: "var(--radius-lg)", maxWidth: "740px", width: "100%", maxHeight: "90vh", display: "flex", flexDirection: "column", boxShadow: "var(--shadow-lg)" }}>
            <div style={{ padding: "1.25rem 1.5rem", borderBottom: "1px solid var(--border-color)", display: "flex", alignItems: "center", justifyContent: "space-between" }}>
              <div>
                <h3 style={{ fontSize: "1.1rem", fontWeight: 700 }}>
                  🏆 Sessiya Reyting Jadvali{" "}
                  {selectedSessionMeta?.scope && (
                    <span className="badge badge-next" style={{ marginLeft: "0.4rem" }}>
                      {selectedSessionMeta.scope === "private" ? "👤 Shaxsiy" : "👥 Guruh"}
                    </span>
                  )}
                </h3>
                <div style={{ fontSize: "0.8rem", color: "var(--text-secondary)" }}>{selectedSessionTitle}</div>
              </div>
              <button
                type="button"
                onClick={() => setSelectedSessionId(null)}
                style={{ background: "none", border: "none", color: "var(--text-secondary)", fontSize: "1.2rem", cursor: "pointer" }}
              >
                ✕
              </button>
            </div>

            <div style={{ padding: "1.25rem", overflowY: "auto", flex: 1 }}>
              {loadingLeaderboard ? (
                <div style={{ padding: "3rem", textAlign: "center", color: "var(--text-muted)" }}>Yuklanmoqda...</div>
              ) : leaderboardError ? (
                <div className="alert alert-danger" style={{ margin: "1rem 0" }}>
                  {leaderboardError}
                </div>
              ) : leaderboard.length === 0 ? (
                <div style={{ padding: "3rem", textAlign: "center", color: "var(--text-muted)" }}>
                  Ushbu sessiya bo&apos;yicha hali natijalar mavjud emas.
                </div>
              ) : (
                <table className="data-table">
                  <thead>
                    <tr>
                      <th style={{ width: "60px" }}>O&apos;rin</th>
                      <th>Ishtirokchi</th>
                      <th>Ball</th>
                      <th>Sof Vaqt</th>
                      <th>Natija</th>
                    </tr>
                  </thead>
                  <tbody>
                    {leaderboard.map((entry) => (
                      <tr key={entry.userId}>
                        <td style={{ fontWeight: 700 }}>
                          {entry.rank === 1 ? "🥇 1" : entry.rank === 2 ? "🥈 2" : entry.rank === 3 ? "🥉 3" : entry.rank}
                        </td>
                        <td>
                          <Link
                            href={`/kurs-ishtirokchilari/${encodeURIComponent(String(entry.userId))}`}
                            style={{ fontWeight: 600, color: "#4f46e5", textDecoration: "underline" }}
                          >
                            {entry.name}
                          </Link>
                          {entry.username && (
                            <div style={{ fontSize: "0.75rem", color: "var(--text-secondary)" }}>@{entry.username}</div>
                          )}
                        </td>
                        <td>
                          <b style={{ color: "#059669" }}>{entry.score}</b> / {entry.totalQuestions}
                        </td>
                        <td style={{ fontSize: "0.85rem" }}>
                          ⏱️ {entry.totalTimeSeconds}s
                        </td>
                        <td>
                          <div style={{ display: "flex", gap: "0.35rem", alignItems: "center", flexWrap: "wrap" }}>
                            <span
                              className={entry.accuracy >= 75 ? "badge badge-success" : entry.accuracy >= 50 ? "badge badge-warning" : "badge badge-danger"}
                              style={{ fontSize: "0.75rem" }}
                            >
                              {entry.accuracy}%
                            </span>
                            {entry.passed !== undefined && (
                              <span style={{ fontSize: "0.75rem" }}>
                                {entry.passed ? "✅ O'tdi" : "🟡"}
                              </span>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>

            <div style={{ padding: "1rem 1.5rem", borderTop: "1px solid var(--border-color)", display: "flex", justifyContent: "flex-end" }}>
              <button type="button" onClick={() => setSelectedSessionId(null)} className="btn btn-outline">
                Yopish
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
