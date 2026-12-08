"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Sidebar from "@/components/Sidebar";
import Header from "@/components/Header";
import SessionWarmupBanner from "@/components/SessionWarmupBanner";
import { useAdminSession } from "@/lib/useAdminSession";
import { getQuizBolimLabel, GroupShellMode } from "@/lib/kursMeta";

interface PublicQuizMeta {
  id: string;
  title: string;
  description: string;
  bolim: string;
  source: string | null;
  author: string;
  groupOnly: boolean;
  shuffle: boolean;
  questionsCount: number;
  timeLimitSeconds: number;
  hasImages: boolean;
  command: string;
}

interface QuizPreviewData {
  quiz: PublicQuizMeta;
  savollar: Array<{
    index: number;
    id: string;
    savol: string;
    variantlar: string[];
    timeLimitSeconds: number;
    hasImage: boolean;
  }>;
}

interface AsosiyGroupOption {
  chatId: number;
  title: string;
  mode?: GroupShellMode;
  status: string;
}

export default function QuizzesPage() {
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

  const [quizzes, setQuizzes] = useState<PublicQuizMeta[]>([]);
  const [bolimCounts, setBolimCounts] = useState<Record<string, number>>({});
  const [totalAll, setTotalAll] = useState(0);
  const [selectedBolim, setSelectedBolim] = useState("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [copiedMsg, setCopiedMsg] = useState<string | null>(null);

  // Xavfsiz ko'rik modali
  const [previewQuizId, setPreviewQuizId] = useState<string | null>(null);
  const [previewData, setPreviewData] = useState<QuizPreviewData | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);

  // Guruhga yuborish modali
  const [launchQuiz, setLaunchQuiz] = useState<PublicQuizMeta | null>(null);
  const [asosiyGroups, setAsosiyGroups] = useState<AsosiyGroupOption[]>([]);
  const [launchChatId, setLaunchChatId] = useState("");
  const [launchAction, setLaunchAction] = useState<"announce" | "start">("announce");
  const [launching, setLaunching] = useState(false);
  const [launchError, setLaunchError] = useState<string | null>(null);

  useEffect(() => {
    if (!previewQuizId && !launchQuiz) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (previewQuizId) setPreviewQuizId(null);
        else if (launchQuiz && !launching) setLaunchQuiz(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [previewQuizId, launchQuiz, launching]);

  useEffect(() => {
    if (!isReady) return;
    let cancelled = false;

    const loadQuizzes = async () => {
      setLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams();
        if (selectedBolim !== "all") params.set("bolim", selectedBolim);
        if (searchQuery.trim()) params.set("q", searchQuery.trim());
        const qs = params.toString();

        const res = await fetch(`/api/quizzes${qs ? `?${qs}` : ""}`);
        if (res.status === 401) {
          router.push("/login");
          return;
        }
        const data = await res.json().catch(() => null);
        if (cancelled) return;
        if (res.ok && data?.ok) {
          setQuizzes(data.quizzes || []);
          setBolimCounts(data.bolimCounts || {});
          setTotalAll(typeof data.totalAll === "number" ? data.totalAll : (data.quizzes || []).length);
        } else {
          setError(data?.message || "Quizlar katalogini yuklashda xatolik yuz berdi.");
        }
      } catch {
        if (!cancelled) setError("Server bilan bog'lanishda xatolik yuz berdi.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    const timer = setTimeout(loadQuizzes, 200);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [isReady, selectedBolim, searchQuery, router]);

  const copyText = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedMsg(`${label} nusxalandi: ${text}`);
      setTimeout(() => setCopiedMsg(null), 3000);
    } catch {
      setCopiedMsg(text);
    }
  };

  const openPreview = async (quiz: PublicQuizMeta) => {
    setPreviewQuizId(quiz.id);
    setPreviewData(null);
    setPreviewError(null);
    setPreviewLoading(true);

    try {
      const res = await fetch(`/api/quizzes?quizId=${encodeURIComponent(quiz.id)}`);
      if (res.status === 401) {
        router.push("/login");
        return;
      }
      const data = await res.json().catch(() => null);
      if (res.ok && data?.ok) {
        setPreviewData({ quiz: data.quiz, savollar: data.savollar || [] });
      } else {
        setPreviewError(data?.message || "Quiz savollarini yuklab bo'lmadi.");
      }
    } catch {
      setPreviewError("Server bilan bog'lanishda xatolik yuz berdi.");
    } finally {
      setPreviewLoading(false);
    }
  };

  const openLaunchModal = async (quiz: PublicQuizMeta) => {
    setLaunchQuiz(quiz);
    setLaunchError(null);
    setLaunchAction("announce");
    setLaunchChatId("");

    try {
      let groups = asosiyGroups;
      if (groups.length === 0) {
        const res = await fetch("/api/groups?mode=asosiy&limit=100");
        if (res.status === 401) {
          router.push("/login");
          return;
        }
        const data = await res.json().catch(() => null);
        if (res.ok && data?.ok) {
          groups = (data.groups || []).filter(
            (g: AsosiyGroupOption) => g.status === "active" && Number(g.chatId) < 0
          );
          setAsosiyGroups(groups);
        }
      }
      if (groups[0]) {
        setLaunchChatId(String(groups[0].chatId));
      }
    } catch {
      setLaunchError("Asosiy guruhlar ro'yxatini yuklab bo'lmadi.");
    }
  };

  const handleLaunchSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!launchQuiz || !launchChatId) return;
    setLaunching(true);
    setLaunchError(null);

    try {
      const res = await fetch(`/api/groups/${encodeURIComponent(launchChatId)}/start-quiz`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          quizId: launchQuiz.id,
          action: launchAction,
        }),
      });
      if (res.status === 401) {
        router.push("/login");
        return;
      }
      const data = await res.json().catch(() => null);
      if (res.ok && data?.ok) {
        setLaunchQuiz(null);
        setCopiedMsg(data.message || "Viktorina guruhga muvaffaqiyatli yuborildi!");
      } else {
        setLaunchError(data?.message || "Guruhda testni boshlashda xatolik yuz berdi.");
      }
    } catch {
      setLaunchError("Server bilan bog'lanishda xatolik yuz berdi.");
    } finally {
      setLaunching(false);
    }
  };

  const totalQuestionsShown = quizzes.reduce((acc, q) => acc + q.questionsCount, 0);
  const bolimKeys = Object.keys(bolimCounts).sort();

  return (
    <div className="app-layout">
      <Sidebar isOpen={sidebarOpen} onClose={() => setSidebarOpen(false)} />

      <div className="main-content">
        <Header
          title="Ommaviy Quizlar Katalogi"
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

          <div className="grid-cards">
            <div className="stat-card">
              <div className="stat-header">
                <span>🧪 Ommaviy Quizlar</span>
              </div>
              <div className="stat-value">{totalAll} ta</div>
              <div className="stat-desc">Asosiy guruhlar va @jdaquizkod uchun</div>
            </div>
            <div className="stat-card">
              <div className="stat-header">
                <span>📋 Filtrdagi Savollar</span>
              </div>
              <div className="stat-value">{totalQuestionsShown} ta</div>
              <div className="stat-desc">{quizzes.length} ta tanlangan test to&apos;plamida</div>
            </div>
            <div className="stat-card">
              <div className="stat-header">
                <span>🗂 Fan Bo&apos;limlari</span>
              </div>
              <div className="stat-value">{bolimKeys.length} ta</div>
              <div className="stat-desc">Kimyo, maktab darsliklari va qo&apos;shimcha fanlar</div>
            </div>
          </div>

          <div className="content-card">
            <div className="card-header">
              <div>
                <h3 className="card-title">🧪 Barcha Ommaviy Quizlar ({quizzes.length} ta)</h3>
                <p style={{ fontSize: "0.8rem", color: "var(--text-secondary)" }}>
                  Test kodini yoki guruhda boshlash havolasini 1-klikda nusxalang, savollarini tekshiring yoki istalgan ommaviy guruhda ishga tushiring.
                </p>
              </div>
              <div className="search-box">
                <span className="search-icon">🔍</span>
                <input
                  type="text"
                  placeholder="Kod, mavzu yoki manba bo'yicha qidiruv..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="search-input"
                  style={{ minWidth: "280px" }}
                />
              </div>
            </div>

            <div className="filter-strip">
              <button
                type="button"
                onClick={() => setSelectedBolim("all")}
                className={`btn ${selectedBolim === "all" ? "btn-primary" : "btn-outline"}`}
                style={{ fontSize: "0.78rem", padding: "0.3rem 0.7rem" }}
              >
                Barchasi ({totalAll})
              </button>
              {bolimKeys.map((bKey) => (
                <button
                  key={bKey}
                  type="button"
                  onClick={() => setSelectedBolim(bKey)}
                  className={`btn ${selectedBolim === bKey ? "btn-primary" : "btn-outline"}`}
                  style={{ fontSize: "0.78rem", padding: "0.3rem 0.7rem" }}
                >
                  {getQuizBolimLabel(bKey)} ({bolimCounts[bKey]})
                </button>
              ))}
            </div>

            {error && <div className="alert alert-danger" style={{ margin: "1rem" }}>{error}</div>}
            {copiedMsg && <div className="alert alert-success" style={{ margin: "1rem" }}>{copiedMsg}</div>}

            <div className="table-responsive">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Kod / Buyruq</th>
                    <th>Bo&apos;lim</th>
                    <th>Test Nomi & Manba</th>
                    <th>Savollar</th>
                    <th>Xususiyatlar</th>
                    <th>Amallar</th>
                  </tr>
                </thead>
                <tbody>
                  {loading ? (
                    <tr>
                      <td colSpan={6} style={{ textAlign: "center", padding: "2rem" }}>
                        ⏳ Yuklanmoqda...
                      </td>
                    </tr>
                  ) : quizzes.length === 0 ? (
                    <tr>
                      <td colSpan={6} style={{ textAlign: "center", padding: "2rem", color: "var(--text-muted)" }}>
                        Qidiruv bo&apos;yicha ommaviy testlar topilmadi.
                      </td>
                    </tr>
                  ) : (
                    quizzes.map((q) => (
                      <tr key={q.id}>
                        <td>
                          <code>{q.command}</code>
                          <div style={{ display: "flex", gap: "0.3rem", marginTop: "4px" }}>
                            <button
                              type="button"
                              onClick={() => copyText(q.command, "Buyruq")}
                              className="btn btn-outline"
                              style={{ fontSize: "0.7rem", padding: "0.15rem 0.45rem" }}
                            >
                              📋 Kod
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                copyText(
                                  `https://t.me/jdakimyoquizbot?startgroup=quiz_${q.id}`,
                                  "Startgroup havola"
                                )
                              }
                              className="btn btn-outline"
                              style={{ fontSize: "0.7rem", padding: "0.15rem 0.45rem" }}
                            >
                              🔗 Havola
                            </button>
                          </div>
                        </td>
                        <td>
                          <span className="badge badge-next">{getQuizBolimLabel(q.bolim)}</span>
                        </td>
                        <td>
                          <div style={{ fontWeight: 600 }}>{q.title}</div>
                          <div style={{ fontSize: "0.76rem", color: "var(--text-secondary)" }}>
                            {q.description}
                          </div>
                          {q.source && (
                            <div style={{ fontSize: "0.72rem", color: "var(--text-muted)", marginTop: "2px" }}>
                              📖 Manba: {q.source}
                            </div>
                          )}
                        </td>
                        <td>
                          <b>{q.questionsCount} ta</b>
                          <div style={{ fontSize: "0.74rem", color: "var(--text-muted)" }}>
                            ⏱ {q.timeLimitSeconds}s
                          </div>
                        </td>
                        <td>
                          <div style={{ display: "flex", gap: "0.3rem", flexWrap: "wrap" }}>
                            {q.hasImages && <span className="badge badge-warning">🖼 Rasmli</span>}
                            {q.shuffle && <span className="badge badge-success">🔀 Aralash</span>}
                            {q.groupOnly && <span className="badge badge-next">👥 Guruh</span>}
                          </div>
                        </td>
                        <td>
                          <div style={{ display: "flex", gap: "0.4rem", flexWrap: "wrap" }}>
                            <button
                              type="button"
                              onClick={() => openPreview(q)}
                              className="btn btn-outline"
                              style={{ fontSize: "0.75rem", padding: "0.28rem 0.55rem" }}
                            >
                              👁 Savollar
                            </button>
                            <button
                              type="button"
                              onClick={() => openLaunchModal(q)}
                              className="btn btn-primary"
                              style={{ fontSize: "0.75rem", padding: "0.28rem 0.55rem" }}
                            >
                              ▶️ Guruhga
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </main>
      </div>

      {/* Savollarni ko'rish modali */}
      {previewQuizId && (
        <div
          style={{
            position: "fixed",
            inset: 0,
            background: "rgba(0,0,0,0.75)",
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
              maxWidth: "740px",
              width: "100%",
              maxHeight: "90vh",
              overflowY: "auto",
              padding: "1.25rem 1.5rem",
            }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "0.8rem" }}>
              <div>
                <h3 style={{ fontSize: "1.05rem", fontWeight: 700 }}>
                  👁 {previewData?.quiz.title || previewQuizId}
                </h3>
                <div style={{ fontSize: "0.75rem", color: "var(--text-muted)" }}>
                  🔒 To&apos;g&apos;ri javob kalitlari xavfsizlik maqsadida yashirilgan.
                </div>
              </div>
              <button
                type="button"
                onClick={() => setPreviewQuizId(null)}
                style={{ background: "none", border: "none", color: "var(--text-secondary)", fontSize: "1.2rem", cursor: "pointer" }}
              >
                ✕
              </button>
            </div>

            {previewLoading ? (
              <div style={{ padding: "2rem", textAlign: "center" }}>⏳ Yuklanmoqda...</div>
            ) : previewError ? (
              <div className="alert alert-danger">{previewError}</div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: "0.7rem" }}>
                {(previewData?.savollar || []).map((s) => (
                  <div
                    key={s.id}
                    style={{
                      padding: "0.75rem",
                      borderRadius: "var(--radius-sm)",
                      border: "1px solid var(--border-color)",
                      background: "var(--bg-primary)",
                    }}
                  >
                    <div style={{ fontWeight: 600, fontSize: "0.87rem", marginBottom: "0.45rem" }}>
                      {s.index}. {s.savol} {s.hasImage ? "🖼" : ""}
                    </div>
                    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: "0.3rem", fontSize: "0.81rem", color: "var(--text-secondary)" }}>
                      {s.variantlar.map((opt, idx) => (
                        <div key={idx}>
                          <b>{String.fromCharCode(65 + idx)})</b> {opt}
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Asosiy guruhda testni boshlash modali */}
      {launchQuiz && (
        <div
          style={{
            position: "fixed",
            inset: 0,
            background: "rgba(0,0,0,0.75)",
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
              maxWidth: "500px",
              width: "100%",
              padding: "1.25rem 1.5rem",
            }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "0.85rem" }}>
              <div>
                <h3 style={{ fontSize: "1.02rem", fontWeight: 700 }}>▶️ Guruhda boshlash</h3>
                <div style={{ fontSize: "0.78rem", color: "var(--text-secondary)" }}>
                  {launchQuiz.title} (<code>{launchQuiz.command}</code>)
                </div>
              </div>
              <button
                type="button"
                disabled={launching}
                onClick={() => setLaunchQuiz(null)}
                style={{ background: "none", border: "none", color: "var(--text-secondary)", fontSize: "1.2rem", cursor: "pointer" }}
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleLaunchSubmit} style={{ display: "flex", flexDirection: "column", gap: "0.85rem" }}>
              {launchError && <div className="alert alert-danger" style={{ marginBottom: 0 }}>{launchError}</div>}

              <div>
                <label className="form-label" htmlFor="asosiyGroupSelect">
                  Maqsadli guruh (🟢 Asosiy rejimdagi faol guruhlar)
                </label>
                {asosiyGroups.length === 0 ? (
                  <div className="alert alert-info" style={{ marginBottom: 0 }}>
                    Faol asosiy guruhlar topilmadi.
                  </div>
                ) : (
                  <select
                    id="asosiyGroupSelect"
                    className="form-input"
                    value={launchChatId}
                    onChange={(e) => setLaunchChatId(e.target.value)}
                  >
                    {asosiyGroups.map((g) => (
                      <option key={g.chatId} value={String(g.chatId)}>
                        {g.title} [{g.chatId}]
                      </option>
                    ))}
                  </select>
                )}
              </div>

              <div style={{ display: "flex", flexDirection: "column", gap: "0.45rem" }}>
                <label style={{ display: "flex", alignItems: "center", gap: "0.5rem", fontSize: "0.85rem", cursor: "pointer" }}>
                  <input
                    type="radio"
                    checked={launchAction === "announce"}
                    onChange={() => setLaunchAction("announce")}
                  />
                  <span>📣 E&apos;lon kartochkasi yuborish («▶️ Testni boshlash» tugmasi bilan)</span>
                </label>
                <label style={{ display: "flex", alignItems: "center", gap: "0.5rem", fontSize: "0.85rem", cursor: "pointer" }}>
                  <input
                    type="radio"
                    checked={launchAction === "start"}
                    onChange={() => setLaunchAction("start")}
                  />
                  <span>▶️ Darhol savollarni (poll) boshlash</span>
                </label>
              </div>

              <div style={{ display: "flex", justifyContent: "flex-end", gap: "0.65rem" }}>
                <button type="button" disabled={launching} onClick={() => setLaunchQuiz(null)} className="btn btn-outline">
                  Bekor qilish
                </button>
                <button
                  type="submit"
                  disabled={launching || asosiyGroups.length === 0 || !launchChatId}
                  className="btn btn-primary"
                >
                  {launching ? "⏳ Yuborilmoqda..." : "🚀 Yuborish"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
