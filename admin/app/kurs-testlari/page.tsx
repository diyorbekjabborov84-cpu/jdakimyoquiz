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
  GroupShellMode,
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
  faol?: boolean;
  otishChegarasiFoiz: number;
  hasCustomPassThreshold?: boolean;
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

interface SafePreviewPayload {
  lesson: KursLessonMeta;
  savollar: Array<{
    index: number;
    id: string;
    savol: string;
    variantlar: [string, string, string, string];
  }>;
  mashqlar: Array<{
    index: number;
    id: string;
    savol: string;
  }>;
}

interface CourseGroupOption {
  chatId: number;
  title: string;
  mode?: GroupShellMode;
  status: string;
  cohortLabel?: string | null;
  unlockedQuizIds?: string[] | null;
}

function resolveModeToTrack(mode?: GroupShellMode): KursTrackId | null {
  if (mode === "kurs" || mode === "kurs_k0_ch1") return "k0_ch1";
  if (mode === "kurs_k0_ch2") return "k0_ch2";
  if (mode === "kurs_org_0") return "org_0";
  return null;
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
  const [busyQuizId, setBusyQuizId] = useState<string | null>(null);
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

  // Xavfsiz ko'rib chiqish modali (javob kalitlarisiz)
  const [previewLessonId, setPreviewLessonId] = useState<string | null>(null);
  const [previewData, setPreviewData] = useState<SafePreviewPayload | null>(null);
  const [previewTab, setPreviewTab] = useState<"savollar" | "mashqlar">("savollar");
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);

  // Guruhga yuborish modali
  const [launchLesson, setLaunchLesson] = useState<KursLessonMeta | null>(null);
  const [courseGroups, setCourseGroups] = useState<CourseGroupOption[]>([]);
  const [launchChatId, setLaunchChatId] = useState<string>("");
  const [launchAction, setLaunchAction] = useState<"announce" | "start">("announce");
  const [launchAutoUnlock, setLaunchAutoUnlock] = useState(true);
  const [launching, setLaunching] = useState(false);
  const [launchError, setLaunchError] = useState<string | null>(null);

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
    if (!showUploadModal && !previewLessonId && !launchLesson) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (previewLessonId) setPreviewLessonId(null);
        else if (launchLesson && !launching) setLaunchLesson(null);
        else if (showUploadModal && !uploading) setShowUploadModal(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [showUploadModal, uploading, previewLessonId, launchLesson, launching]);

  useEffect(() => {
    if (!isReady) return;
    void fetchAll(trackFilter, turFilter);
    return () => {
      abortRef.current?.abort();
    };
  }, [isReady, trackFilter, turFilter]);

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

  const handleToggleLessonFaol = async (lesson: KursLessonMeta) => {
    const currentFaol = lesson.faol !== false;
    const nextFaol = !currentFaol;
    setBusyQuizId(lesson.quizId);
    setError(null);
    setSuccessMsg(null);

    try {
      const res = await fetch(`/api/kurs/darslar/${encodeURIComponent(lesson.quizId)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ faol: nextFaol }),
      });
      if (res.status === 401) {
        router.push("/login");
        return;
      }
      const data = await res.json().catch(() => null);
      if (res.ok && data?.ok) {
        setDarslar((prev) =>
          prev.map((item) => (item.quizId === lesson.quizId ? { ...item, ...data.lesson } : item))
        );
        fetch("/api/kurs/tracks")
          .then((r) => (r.ok ? r.json() : null))
          .then((td) => {
            if (td?.ok && Array.isArray(td.tracks)) setTracks(td.tracks);
          })
          .catch(() => {});
        setSuccessMsg(
          `«${lesson.mavzu}» moduli ${nextFaol ? "🟢 faollashtirildi" : "⏸ vaqtincha yashirildi"}.`
        );
      } else {
        setError(data?.message || "Modul holatini yangilashda xatolik yuz berdi.");
      }
    } catch {
      setError("Server bilan bog'lanishda xatolik yuz berdi.");
    } finally {
      setBusyQuizId(null);
    }
  };

  const handleEditPassThreshold = async (lesson: KursLessonMeta) => {
    const raw = window.prompt(
      `«${lesson.mavzu}» uchun o'tish chegarasi foizini kiriting (1 dan 100 gacha):`,
      String(lesson.otishChegarasiFoiz)
    );
    if (raw === null) return;
    const parsed = Number(raw.trim());
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 100) {
      setError("O'tish chegarasi 1 va 100 orasidagi butun son bo'lishi kerak.");
      return;
    }

    setBusyQuizId(lesson.quizId);
    setError(null);
    setSuccessMsg(null);

    try {
      const res = await fetch(`/api/kurs/darslar/${encodeURIComponent(lesson.quizId)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ otishChegarasiFoiz: parsed }),
      });
      if (res.status === 401) {
        router.push("/login");
        return;
      }
      const data = await res.json().catch(() => null);
      if (res.ok && data?.ok) {
        setDarslar((prev) =>
          prev.map((item) => (item.quizId === lesson.quizId ? { ...item, ...data.lesson } : item))
        );
        setSuccessMsg(`«${lesson.mavzu}» o'tish chegarasi ${parsed}% ga yangilandi.`);
      } else {
        setError(data?.message || "O'tish chegarasini saqlashda xatolik yuz berdi.");
      }
    } catch {
      setError("Server bilan bog'lanishda xatolik yuz berdi.");
    } finally {
      setBusyQuizId(null);
    }
  };

  const openPreviewModal = async (lesson: KursLessonMeta) => {
    setPreviewLessonId(lesson.quizId);
    setPreviewData(null);
    setPreviewTab("savollar");
    setPreviewError(null);
    setPreviewLoading(true);

    try {
      const res = await fetch(`/api/kurs/darslar/${encodeURIComponent(lesson.quizId)}`);
      if (res.status === 401) {
        router.push("/login");
        return;
      }
      const data = await res.json().catch(() => null);
      if (res.ok && data?.ok) {
        setPreviewData({
          lesson: data.lesson,
          savollar: data.savollar || [],
          mashqlar: data.mashqlar || [],
        });
      } else {
        setPreviewError(data?.message || "Savollarni yuklashda xatolik yuz berdi.");
      }
    } catch {
      setPreviewError("Server bilan bog'lanishda xatolik yuz berdi.");
    } finally {
      setPreviewLoading(false);
    }
  };

  const openLaunchToGroupModal = async (lesson: KursLessonMeta) => {
    setLaunchLesson(lesson);
    setLaunchError(null);
    setLaunchAction("announce");
    setLaunchAutoUnlock(true);
    setLaunchChatId("");

    try {
      let groupsList = courseGroups;
      if (groupsList.length === 0) {
        const res = await fetch("/api/groups?limit=100");
        if (res.status === 401) {
          router.push("/login");
          return;
        }
        const data = await res.json().catch(() => null);
        if (res.ok && data?.ok) {
          groupsList = (data.groups || []).filter(
            (g: CourseGroupOption) =>
              g.status === "active" &&
              Number(g.chatId) < 0 &&
              resolveModeToTrack(g.mode) !== null
          );
          setCourseGroups(groupsList);
        }
      }
      const matching = groupsList.filter((g) => resolveModeToTrack(g.mode) === lesson.trackId);
      if (matching[0]) {
        setLaunchChatId(String(matching[0].chatId));
      }
    } catch {
      setLaunchError("Kurs guruhlarini yuklab bo'lmadi.");
    }
  };

  const handleLaunchSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!launchLesson || !launchChatId) {
      setLaunchError("Guruhni tanlang.");
      return;
    }
    setLaunching(true);
    setLaunchError(null);
    setError(null);
    setSuccessMsg(null);

    try {
      const res = await fetch(`/api/groups/${encodeURIComponent(launchChatId)}/start-quiz`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          quizId: launchLesson.quizId,
          action: launchAction,
          autoUnlock: launchAutoUnlock,
        }),
      });
      if (res.status === 401) {
        router.push("/login");
        return;
      }
      const data = await res.json().catch(() => null);
      if (res.ok && data?.ok) {
        setLaunchLesson(null);
        setSuccessMsg(data.message || "Test guruhga muvaffaqiyatli yuborildi!");
      } else {
        setLaunchError(data?.message || "Guruhga test yuborishda xatolik yuz berdi.");
      }
    } catch {
      setLaunchError("Server bilan bog'lanishda xatolik yuz berdi.");
    } finally {
      setLaunching(false);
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
  const compatibleLaunchGroups = launchLesson
    ? courseGroups.filter((g) => resolveModeToTrack(g.mode) === launchLesson.trackId)
    : [];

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
                  Modullarni vaqtincha yashirish, o&apos;tish foizini o&apos;zgartirish, savollar/mashqlarni xavfsiz ko&apos;zdan kechirish va guruhga 1-klikda yuborish mumkin.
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
                    <th>Holati</th>
                    <th>Savollar / Mashq</th>
                    <th>O&apos;tish %</th>
                    <th>Amallar</th>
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
                      const isFaol = lesson.faol !== false;
                      const isBusy = busyQuizId === lesson.quizId;
                      return (
                        <tr key={lesson.quizId} style={{ opacity: isFaol ? 1 : 0.65 }}>
                          <td>
                            <span className="badge badge-next">
                              {trMeta.icon} {trMeta.shortTitle}
                            </span>
                          </td>
                          <td>
                            <span className="badge badge-success" style={{ textTransform: "none" }}>
                              {turMeta.icon} {lesson.dars}-{lesson.tur}
                            </span>
                            <div style={{ fontSize: "0.72rem", marginTop: "3px" }}>
                              <code>/quiz_{lesson.quizId}</code>
                            </div>
                          </td>
                          <td>
                            <div style={{ fontWeight: 600 }}>{lesson.mavzu}</div>
                            <div style={{ fontSize: "0.73rem", color: "var(--text-muted)" }}>
                              {lesson.papka ? `📁 ${lesson.papka} · ` : ""}
                              Yangilangan: {formatDate(lesson.updatedAt)}
                            </div>
                          </td>
                          <td>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => handleToggleLessonFaol(lesson)}
                              className={`btn ${isFaol ? "btn-outline" : "btn-primary"}`}
                              style={{ fontSize: "0.74rem", padding: "0.25rem 0.55rem" }}
                              title="Botda ko'rinishini yoqish yoki vaqtincha yashirish"
                            >
                              {isFaol ? "🟢 Faol" : "⏸ Yashirin"}
                            </button>
                          </td>
                          <td>
                            <b>{lesson.testlarSoni}</b> savol
                            {lesson.mashqlarSoni > 0 ? ` · ${lesson.mashqlarSoni} mashq` : ""}
                          </td>
                          <td>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => handleEditPassThreshold(lesson)}
                              className="btn btn-outline"
                              style={{ fontSize: "0.75rem", padding: "0.22rem 0.5rem" }}
                              title="O'tish chegarasi foizini tahrirlash"
                            >
                              🎯 {lesson.otishChegarasiFoiz}% ✏️
                            </button>
                          </td>
                          <td>
                            <div style={{ display: "flex", gap: "0.4rem", flexWrap: "wrap" }}>
                              <button
                                type="button"
                                onClick={() => openPreviewModal(lesson)}
                                className="btn btn-outline"
                                style={{ fontSize: "0.75rem", padding: "0.28rem 0.55rem" }}
                              >
                                👁 Savollar
                              </button>
                              {isFaol && lesson.testlarSoni > 0 && (
                                <button
                                  type="button"
                                  onClick={() => openLaunchToGroupModal(lesson)}
                                  className="btn btn-primary"
                                  style={{ fontSize: "0.75rem", padding: "0.28rem 0.55rem" }}
                                >
                                  ▶️ Guruhga
                                </button>
                              )}
                            </div>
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

      {/* 1. Xavfsiz Savollar & Mashqlar Ko'rik Modali */}
      {previewLessonId && (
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
              maxWidth: "760px",
              width: "100%",
              maxHeight: "90vh",
              overflowY: "auto",
              padding: "1.25rem 1.5rem",
            }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "0.75rem" }}>
              <div>
                <h3 style={{ fontSize: "1.05rem", fontWeight: 700 }}>
                  👁 {previewData?.lesson.mavzu || previewLessonId}
                </h3>
                <div style={{ fontSize: "0.76rem", color: "var(--text-muted)" }}>
                  🔒 Xavfsizlik qoidasi: javob kalitlari va yechimlar Admin API orqali uzatilmaydi.
                </div>
              </div>
              <button
                type="button"
                onClick={() => setPreviewLessonId(null)}
                style={{ background: "none", border: "none", color: "var(--text-secondary)", fontSize: "1.2rem", cursor: "pointer" }}
              >
                ✕
              </button>
            </div>

            {previewLoading ? (
              <div style={{ padding: "2rem", textAlign: "center" }}>⏳ Yuklanmoqda...</div>
            ) : previewError ? (
              <div className="alert alert-danger">{previewError}</div>
            ) : previewData ? (
              <>
                <div style={{ display: "flex", gap: "0.5rem", marginBottom: "0.9rem" }}>
                  <button
                    type="button"
                    onClick={() => setPreviewTab("savollar")}
                    className={`btn ${previewTab === "savollar" ? "btn-primary" : "btn-outline"}`}
                    style={{ fontSize: "0.8rem" }}
                  >
                    🧪 Test savollari ({previewData.savollar.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setPreviewTab("mashqlar")}
                    className={`btn ${previewTab === "mashqlar" ? "btn-primary" : "btn-outline"}`}
                    style={{ fontSize: "0.8rem" }}
                  >
                    📝 Mustaqil mashqlar ({previewData.mashqlar.length})
                  </button>
                </div>

                {previewTab === "savollar" ? (
                  <div style={{ display: "flex", flexDirection: "column", gap: "0.75rem" }}>
                    {previewData.savollar.map((q) => (
                      <div
                        key={q.id}
                        style={{
                          padding: "0.8rem",
                          borderRadius: "var(--radius-sm)",
                          border: "1px solid var(--border-color)",
                          background: "var(--bg-primary)",
                        }}
                      >
                        <div style={{ fontWeight: 600, fontSize: "0.88rem", marginBottom: "0.5rem" }}>
                          {q.index}. {q.savol}
                        </div>
                        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: "0.35rem", fontSize: "0.82rem", color: "var(--text-secondary)" }}>
                          {["A", "B", "C", "D"].map((letter, idx) => (
                            <div key={letter}>
                              <b>{letter})</b> {q.variantlar[idx]}
                            </div>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                ) : previewData.mashqlar.length === 0 ? (
                  <div className="alert alert-info">Ushbu modulda ochiq mustaqil mashqlar yo&apos;q.</div>
                ) : (
                  <div style={{ display: "flex", flexDirection: "column", gap: "0.65rem" }}>
                    {previewData.mashqlar.map((m) => (
                      <div
                        key={m.id}
                        style={{
                          padding: "0.75rem",
                          borderRadius: "var(--radius-sm)",
                          border: "1px solid var(--border-color)",
                          background: "var(--bg-primary)",
                          fontSize: "0.86rem",
                        }}
                      >
                        <b>{m.index}-mashq.</b> {m.savol}
                      </div>
                    ))}
                  </div>
                )}
              </>
            ) : null}
          </div>
        </div>
      )}

      {/* 2. Kurs testini guruhga yuborish modali */}
      {launchLesson && (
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
              maxWidth: "520px",
              width: "100%",
              padding: "1.25rem 1.5rem",
            }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "0.85rem" }}>
              <div>
                <h3 style={{ fontSize: "1.02rem", fontWeight: 700 }}>
                  ▶️ Guruhga yuborish — {launchLesson.dars}-{launchLesson.tur}
                </h3>
                <div style={{ fontSize: "0.78rem", color: "var(--text-secondary)" }}>
                  {launchLesson.mavzu} (<code>{launchLesson.quizId}</code>)
                </div>
              </div>
              <button
                type="button"
                disabled={launching}
                onClick={() => setLaunchLesson(null)}
                style={{ background: "none", border: "none", color: "var(--text-secondary)", fontSize: "1.2rem", cursor: "pointer" }}
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleLaunchSubmit} style={{ display: "flex", flexDirection: "column", gap: "0.85rem" }}>
              {launchError && <div className="alert alert-danger" style={{ marginBottom: 0 }}>{launchError}</div>}

              <div>
                <label className="form-label" htmlFor="kursGroupSelect">
                  Maqsadli kurs guruhi ({getTrackUiMeta(launchLesson.trackId).shortTitle})
                </label>
                {compatibleLaunchGroups.length === 0 ? (
                  <div className="alert alert-info" style={{ marginBottom: 0 }}>
                    Ushbu kurs bo&apos;limiga biriktirilgan faol Telegram guruh topilmadi. Avval «Guruhlar» sahifasidan guruh rejimini o&apos;rnating.
                  </div>
                ) : (
                  <select
                    id="kursGroupSelect"
                    className="form-input"
                    value={launchChatId}
                    onChange={(e) => setLaunchChatId(e.target.value)}
                  >
                    {compatibleLaunchGroups.map((g) => (
                      <option key={g.chatId} value={String(g.chatId)}>
                        {g.title} {g.cohortLabel ? `(${g.cohortLabel})` : ""} [{g.chatId}]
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

              <label style={{ display: "flex", alignItems: "center", gap: "0.5rem", fontSize: "0.82rem", cursor: "pointer" }}>
                <input
                  type="checkbox"
                  checked={launchAutoUnlock}
                  onChange={(e) => setLaunchAutoUnlock(e.target.checked)}
                />
                <span>🔓 Agar tanlangan guruhda bu dars yopiq bo&apos;lsa, avtomatik ochiq testlarga qo&apos;shilsin</span>
              </label>

              <div style={{ display: "flex", justifyContent: "flex-end", gap: "0.65rem" }}>
                <button type="button" disabled={launching} onClick={() => setLaunchLesson(null)} className="btn btn-outline">
                  Bekor qilish
                </button>
                <button
                  type="submit"
                  disabled={launching || compatibleLaunchGroups.length === 0 || !launchChatId}
                  className="btn btn-primary"
                >
                  {launching ? "⏳ Yuborilmoqda..." : "🚀 Yuborish"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* 3. JSON Yuklash Modali */}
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
