"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Sidebar from "@/components/Sidebar";
import Header from "@/components/Header";
import SessionWarmupBanner from "@/components/SessionWarmupBanner";
import { useAdminSession } from "@/lib/useAdminSession";
import {
  getContentTypeUiMeta,
  getTrackUiMeta,
  KURS_CONTENT_TYPES_UI,
  KURS_TRACKS_UI,
  KursContentType,
  KursTrackId,
} from "@/lib/kursMeta";

interface KursLessonMeta {
  quizId: string;
  trackId: KursTrackId;
  tur: KursContentType;
  dars: number;
  mavzu: string;
  papka?: string | null;
  otishChegarasiFoiz: number;
  testlarSoni: number;
  mashqlarSoni: number;
  updatedAt?: string | null;
}

interface KursTrackCardInfo {
  trackId: KursTrackId;
  title: string;
  shortTitle: string;
  quizPrefix: string;
  itemsCount: number;
  activeQuizzesCount: number;
  questionsCount: number;
  countsByType: Record<KursContentType, number>;
  settings?: {
    enabled: boolean;
    questionTimeSeconds: number;
    passThresholdPercent: number;
  };
}

export default function KursTestlariPage() {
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

  const [tracks, setTracks] = useState<KursTrackCardInfo[]>([]);
  const [darslar, setDarslar] = useState<KursLessonMeta[]>([]);
  const [lastLoadedAt, setLastLoadedAt] = useState<string | null>(null);
  const [trackFilter, setTrackFilter] = useState<"" | KursTrackId>("");
  const [turFilter, setTurFilter] = useState<"" | KursContentType>("");

  const [loading, setLoading] = useState(true);
  const [reloading, setReloading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  // JSON yuklash modali
  const [showUploadModal, setShowUploadModal] = useState(false);
  const [uploadTrackId, setUploadTrackId] = useState<KursTrackId>("k0_ch1");
  const [uploadTur, setUploadTur] = useState<KursContentType>("dars");
  const [uploadDarsNum, setUploadDarsNum] = useState("");
  const [uploadMavzu, setUploadMavzu] = useState("");
  const [uploadJsonText, setUploadJsonText] = useState("");
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const seqRef = useRef<number>(0);

  const fetchAll = async (selectedTrack = trackFilter, selectedTur = turFilter) => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const currentSeq = ++seqRef.current;

    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      if (selectedTrack) params.set("trackId", selectedTrack);
      if (selectedTur) params.set("tur", selectedTur);
      const qs = params.toString();

      const [tracksRes, darsRes] = await Promise.all([
        fetch("/api/kurs/tracks", { signal: controller.signal }),
        fetch(`/api/kurs/darslar${qs ? `?${qs}` : ""}`, { signal: controller.signal }),
      ]);
      if (currentSeq !== seqRef.current) return;

      if (tracksRes.status === 401 || darsRes.status === 401) {
        router.push("/login");
        return;
      }

      const [tracksData, darsData] = await Promise.all([
        tracksRes.json().catch(() => null),
        darsRes.json().catch(() => null),
      ]);
      if (currentSeq !== seqRef.current) return;

      if (tracksRes.ok && tracksData?.ok) {
        setTracks(tracksData.tracks || []);
      }
      if (darsRes.ok && darsData?.ok) {
        setDarslar(darsData.darslar || []);
        setLastLoadedAt(darsData.lastLoadedAt || null);
      } else {
        setError(darsData?.message || "Kurs darslarini yuklashda xatolik yuz berdi.");
      }
    } catch (err: any) {
      if (err?.name === "AbortError") return;
      if (currentSeq === seqRef.current) {
        setError("Server bilan bog'lanishda xatolik yuz berdi.");
      }
    } finally {
      if (currentSeq === seqRef.current) {
        setLoading(false);
      }
    }
  };

  useEffect(() => {
    if (!isReady) return;
    void fetchAll(trackFilter, turFilter);
    return () => {
      abortRef.current?.abort();
    };
  }, [isReady, trackFilter, turFilter]);

  useEffect(() => {
    if (!showUploadModal) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !uploading) setShowUploadModal(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [showUploadModal, uploading]);

  const handleReloadCache = async () => {
    setReloading(true);
    setError(null);
    setSuccessMsg(null);
    try {
      const res = await fetch("/api/kurs/qayta-yuklash", { method: "POST" });
      if (res.status === 401) {
        router.push("/login");
        return;
      }

      const data = await res.json().catch(() => null);
      if (res.ok && data?.ok) {
        await fetchAll(trackFilter, turFilter);
        setSuccessMsg(
          `Kurs kesh yangilandi (${data.lessonsCount ?? 0} ta modul, ${data.quizzesCount ?? 0} ta faol test).`
        );
      } else {
        setError(data?.message || "Kurs testlarini qayta yuklashda xatolik yuz berdi.");
      }
    } catch {
      setError("Server bilan bog'lanishda xatolik yuz berdi.");
    } finally {
      setReloading(false);
    }
  };

  const handleJsonFilePick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadError(null);
    try {
      const content = await file.text();
      setUploadJsonText(content);
    } catch {
      setUploadError("Tanlangan JSON faylni o'qib bo'lmadi.");
    }
  };

  const handleUploadSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!uploadJsonText.trim()) {
      setUploadError("JSON fayl tanlang yoki JSON matnini kiriting.");
      return;
    }

    let parsedJson: any;
    try {
      parsedJson = JSON.parse(uploadJsonText);
    } catch {
      setUploadError("JSON sintaksisi noto'g'ri. Iltimos to'g'ri JSON formatida kiriting.");
      return;
    }

    setUploading(true);
    setUploadError(null);
    setError(null);
    setSuccessMsg(null);

    try {
      const payload =
        parsedJson && typeof parsedJson === "object" && !Array.isArray(parsedJson)
          ? {
              ...parsedJson,
              trackId: uploadTrackId,
              tur: uploadTur,
              ...(uploadDarsNum.trim() ? { dars: Number(uploadDarsNum.trim()) } : {}),
              ...(uploadMavzu.trim() ? { mavzu: uploadMavzu.trim() } : {}),
            }
          : {
              darslar: parsedJson,
              trackId: uploadTrackId,
              tur: uploadTur,
            };

      const res = await fetch("/api/kurs/yuklash", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      if (res.status === 401) {
        router.push("/login");
        return;
      }

      const data = await res.json().catch(() => null);
      if (res.ok && data?.ok) {
        setShowUploadModal(false);
        setUploadJsonText("");
        setUploadDarsNum("");
        setUploadMavzu("");
        setUploadError(null);
        setSuccessMsg(
          `Muvaffaqiyatli yuklandi: ${data.uploadedLessons} ta modul (${data.totalQuestions} savol, ${data.totalExercises} mashq). Test ID: ${(data.quizIds || []).join(", ")}`
        );
        await fetchAll(trackFilter, turFilter);
      } else {
        setUploadError(data?.message || "Kurs testlarini yuklashda xatolik yuz berdi.");
      }
    } catch {
      setUploadError("Yuklash vaqtida server bilan bog'lanishda xatolik yuz berdi.");
    } finally {
      setUploading(false);
    }
  };

  const formatDate = (isoString?: string | null) => {
    if (!isoString) return "—";
    try {
      return new Date(isoString).toLocaleString("uz-UZ", {
        year: "numeric",
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      });
    } catch {
      return isoString;
    }
  };

  const totalQuestions = darslar.reduce((sum, item) => sum + (item.testlarSoni || 0), 0);
  const totalExercises = darslar.reduce((sum, item) => sum + (item.mashqlarSoni || 0), 0);

  return (
    <div className="app-layout">
      <Sidebar isOpen={sidebarOpen} onClose={() => setSidebarOpen(false)} />

      <div className="main-content">
        <Header
          title="Kurs testlari & Bo'limlar"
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

          {/* 3 ta kurs bo'limi jamlanma kartochkalari */}
          <div className="grid-cards">
            {(tracks.length > 0 ? tracks : KURS_TRACKS_UI.map((t) => ({
              trackId: t.id,
              title: t.title,
              shortTitle: t.shortTitle,
              quizPrefix: t.quizPrefix,
              itemsCount: 0,
              activeQuizzesCount: 0,
              questionsCount: 0,
              countsByType: { dars: 0, masala: 0, nazorat: 0 },
              settings: { enabled: true, questionTimeSeconds: 25, passThresholdPercent: 75 },
            }))).map((tr) => {
              const ui = getTrackUiMeta(tr.trackId);
              const isSelected = trackFilter === tr.trackId;
              return (
                <div
                  key={tr.trackId}
                  onClick={() => setTrackFilter(isSelected ? "" : tr.trackId)}
                  className="stat-card"
                  style={{
                    cursor: "pointer",
                    borderColor: isSelected ? ui.badgeColor : undefined,
                    boxShadow: isSelected ? `0 0 0 1px ${ui.badgeColor}` : undefined,
                  }}
                >
                  <div className="stat-header">
                    <span>
                      {ui.icon} <b>{ui.shortTitle}</b>
                    </span>
                    <span className={tr.settings?.enabled === false ? "badge badge-danger" : "badge badge-success"}>
                      {tr.settings?.enabled === false ? "Yopiq" : "Faol"}
                    </span>
                  </div>
                  <div className="stat-value" style={{ fontSize: "1.55rem" }}>
                    {tr.activeQuizzesCount} ta test · {tr.questionsCount} savol
                  </div>
                  <div className="stat-desc" style={{ display: "flex", gap: "0.6rem", flexWrap: "wrap" }}>
                    <span>📖 Dars: {tr.countsByType?.dars ?? 0}</span>
                    <span>🧮 Masala: {tr.countsByType?.masala ?? 0}</span>
                    <span>📝 Nazorat: {tr.countsByType?.nazorat ?? 0}</span>
                  </div>
                  <div className="stat-desc">
                    ⏱ {tr.settings?.questionTimeSeconds ?? 25}s · 🎯 {tr.settings?.passThresholdPercent ?? 75}%
                  </div>
                </div>
              );
            })}
          </div>

          <div className="content-card">
            <div className="card-header">
              <div>
                <h3 className="card-title">
                  📚 Kurs modullari ({darslar.length} ta modul, {totalQuestions} ta savol, {totalExercises} ta mashq)
                </h3>
                <p style={{ fontSize: "0.8rem", color: "var(--text-secondary)", marginTop: "4px" }}>
                  Faqat metama&apos;lumotlar ko&apos;rsatiladi — test javoblari serverda maxfiy saqlanadi.
                </p>
                <div style={{ fontSize: "0.75rem", color: "var(--text-muted)", marginTop: "2px" }}>
                  Oxirgi kesh yangilangan vaqt: <b>{formatDate(lastLoadedAt)}</b>
                </div>
              </div>

              <div style={{ display: "flex", gap: "0.65rem", flexWrap: "wrap" }}>
                <button
                  type="button"
                  onClick={() => {
                    setUploadError(null);
                    setShowUploadModal(true);
                  }}
                  className="btn btn-outline"
                >
                  📤 JSON Test Yuklash
                </button>
                <button
                  type="button"
                  onClick={handleReloadCache}
                  disabled={reloading}
                  className="btn btn-primary"
                >
                  {reloading ? "⏳ Yuklanmoqda..." : "🔄 Keshni yangilash"}
                </button>
              </div>
            </div>

            {/* Bo'lim va Tur filtrlari */}
            <div className="filter-strip">
              <span style={{ fontSize: "0.8rem", color: "var(--text-secondary)" }}>Bo&apos;lim:</span>
              <button
                type="button"
                onClick={() => setTrackFilter("")}
                className={`btn ${trackFilter === "" ? "btn-primary" : "btn-outline"}`}
                style={{ fontSize: "0.78rem", padding: "0.3rem 0.7rem" }}
              >
                Barchasi
              </button>
              {KURS_TRACKS_UI.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setTrackFilter(t.id)}
                  className={`btn ${trackFilter === t.id ? "btn-primary" : "btn-outline"}`}
                  style={{ fontSize: "0.78rem", padding: "0.3rem 0.7rem" }}
                >
                  {t.icon} {t.shortTitle}
                </button>
              ))}

              <span style={{ fontSize: "0.8rem", color: "var(--text-secondary)", marginLeft: "0.75rem" }}>
                Turi:
              </span>
              <button
                type="button"
                onClick={() => setTurFilter("")}
                className={`btn ${turFilter === "" ? "btn-primary" : "btn-outline"}`}
                style={{ fontSize: "0.78rem", padding: "0.3rem 0.7rem" }}
              >
                Hammasi
              </button>
              {KURS_CONTENT_TYPES_UI.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => setTurFilter(c.id)}
                  className={`btn ${turFilter === c.id ? "btn-primary" : "btn-outline"}`}
                  style={{ fontSize: "0.78rem", padding: "0.3rem 0.7rem" }}
                >
                  {c.icon} {c.label}
                </button>
              ))}
            </div>

            {error && <div className="alert alert-danger" style={{ margin: "1rem" }}>{error}</div>}
            {successMsg && <div className="alert alert-success" style={{ margin: "1rem" }}>{successMsg}</div>}

            <div className="table-responsive">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Bo&apos;lim</th>
                    <th>Turi & Tartib</th>
                    <th>Mavzu</th>
                    <th>Quiz Buyrug&apos;i</th>
                    <th>Savollar / Mashq</th>
                    <th>O&apos;tish %</th>
                    <th>Yangilangan</th>
                  </tr>
                </thead>
                <tbody>
                  {loading ? (
                    <tr>
                      <td colSpan={7} style={{ textAlign: "center", padding: "2rem" }}>
                        ⏳ Yuklanmoqda...
                      </td>
                    </tr>
                  ) : darslar.length === 0 ? (
                    <tr>
                      <td colSpan={7} style={{ textAlign: "center", padding: "2.5rem", color: "var(--text-muted)" }}>
                        Tanlangan filtr bo&apos;yicha kurs modullari topilmadi. «JSON Test Yuklash» tugmasi orqali yuklashingiz mumkin.
                      </td>
                    </tr>
                  ) : (
                    darslar.map((lesson) => {
                      const trMeta = getTrackUiMeta(lesson.trackId);
                      const turMeta = getContentTypeUiMeta(lesson.tur);
                      return (
                        <tr key={lesson.quizId}>
                          <td>
                            <span className="badge badge-next">
                              {trMeta.icon} {trMeta.shortTitle}
                            </span>
                          </td>
                          <td>
                            <span className="badge badge-success" style={{ textTransform: "none" }}>
                              {turMeta.icon} {lesson.dars}-{lesson.tur}
                            </span>
                          </td>
                          <td>
                            <div style={{ fontWeight: 600 }}>{lesson.mavzu}</div>
                            {lesson.papka && (
                              <div style={{ fontSize: "0.75rem", color: "var(--text-muted)" }}>
                                📁 {lesson.papka}
                              </div>
                            )}
                          </td>
                          <td>
                            <code>/quiz_{lesson.quizId}</code>
                          </td>
                          <td>
                            <b>{lesson.testlarSoni}</b> savol
                            {lesson.mashqlarSoni > 0 ? ` · ${lesson.mashqlarSoni} mashq` : ""}
                          </td>
                          <td>{lesson.otishChegarasiFoiz}%</td>
                          <td style={{ fontSize: "0.8rem", color: "var(--text-secondary)" }}>
                            {formatDate(lesson.updatedAt)}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </main>
      </div>

      {/* JSON Yuklash Modali */}
      {showUploadModal && (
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
              maxWidth: "620px",
              width: "100%",
              maxHeight: "90vh",
              overflowY: "auto",
              padding: "1.25rem 1.5rem",
            }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "1rem" }}>
              <h3 style={{ fontSize: "1.05rem", fontWeight: 700 }}>📤 Kurs Test Bankini (JSON) Yuklash</h3>
              <button
                type="button"
                disabled={uploading}
                onClick={() => setShowUploadModal(false)}
                style={{ background: "none", border: "none", color: "var(--text-secondary)", fontSize: "1.2rem", cursor: "pointer" }}
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleUploadSubmit} style={{ display: "flex", flexDirection: "column", gap: "0.9rem" }}>
              {uploadError && (
                <div className="alert alert-danger" style={{ marginBottom: 0, whiteSpace: "pre-wrap" }}>
                  {uploadError}
                </div>
              )}

              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: "0.75rem" }}>
                <div>
                  <label className="form-label" htmlFor="upTrack">Kurs Bo&apos;limi</label>
                  <select
                    id="upTrack"
                    className="form-input"
                    value={uploadTrackId}
                    onChange={(e) => setUploadTrackId(e.target.value as KursTrackId)}
                  >
                    {KURS_TRACKS_UI.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.icon} {t.title}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="form-label" htmlFor="upTur">Test Turi</label>
                  <select
                    id="upTur"
                    className="form-input"
                    value={uploadTur}
                    onChange={(e) => setUploadTur(e.target.value as KursContentType)}
                  >
                    {KURS_CONTENT_TYPES_UI.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.icon} {c.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="form-label" htmlFor="upDars">Tartib raqami (ixtiyoriy)</label>
                  <input
                    id="upDars"
                    type="number"
                    min={1}
                    placeholder="Masalan: 17"
                    className="form-input"
                    value={uploadDarsNum}
                    onChange={(e) => setUploadDarsNum(e.target.value)}
                  />
                </div>
              </div>

              <div>
                <label className="form-label" htmlFor="upMavzu">Mavzu / Sarlavha (yassi fayl bo&apos;lsa ixtiyoriy)</label>
                <input
                  id="upMavzu"
                  type="text"
                  placeholder="Masalan: 17-dars. Eritmalar va konsentratsiya"
                  className="form-input"
                  value={uploadMavzu}
                  onChange={(e) => setUploadMavzu(e.target.value)}
                />
              </div>

              <div>
                <label className="form-label" htmlFor="upFile">JSON faylni tanlash (.json)</label>
                <input
                  id="upFile"
                  type="file"
                  accept=".json,application/json"
                  onChange={handleJsonFilePick}
                  className="form-input"
                />
              </div>

              <div>
                <label className="form-label" htmlFor="upJson">Yoki JSON matnini joylashtiring</label>
                <textarea
                  id="upJson"
                  rows={6}
                  className="form-input"
                  placeholder='{"darslar": [...]} yoki {"nomi": "...", "savollar": [...]}'
                  value={uploadJsonText}
                  onChange={(e) => setUploadJsonText(e.target.value)}
                  style={{ fontFamily: "monospace", fontSize: "0.78rem" }}
                />
              </div>

              <div style={{ display: "flex", justifyContent: "flex-end", gap: "0.75rem" }}>
                <button
                  type="button"
                  disabled={uploading}
                  onClick={() => setShowUploadModal(false)}
                  className="btn btn-outline"
                >
                  Yopish
                </button>
                <button type="submit" className="btn btn-primary" disabled={uploading}>
                  {uploading ? "⏳ Yuklanmoqda..." : "🚀 Bazaga yuklash va keshni yangilash"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
