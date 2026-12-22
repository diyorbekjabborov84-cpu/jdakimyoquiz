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
  GROUP_MODE_LABELS,
  GroupShellMode,
  KURS_CONTENT_TYPES_UI,
  KursContentType,
  KursTrackId,
} from "@/lib/kursMeta";

interface GroupItem {
  chatId: number | string;
  title: string;
  type: string;
  status: "active" | "left" | "kicked" | "unknown";
  mode?: GroupShellMode;
  cohortLabel?: string | null;
  unlockedQuizIds?: string[] | null;
  memberCount: number | null;
  lastActivity: string;
  updatedAt: string;
}

interface ModeCounts {
  asosiy: number;
  kurs: number;
  ochiq_emas: number;
  trackCounts?: Record<KursTrackId, number>;
}

interface KursLessonOption {
  quizId: string;
  trackId: KursTrackId;
  tur: KursContentType;
  dars: number;
  mavzu: string;
  faol?: boolean;
  testlarSoni: number;
}

interface PublicQuizOption {
  id: string;
  title: string;
  bolim: string;
  questionsCount: number;
}

function resolveModeToTrack(mode?: GroupShellMode): KursTrackId | null {
  if (mode === "kurs" || mode === "kurs_k0_ch1") return "k0_ch1";
  if (mode === "kurs_k0_ch2") return "k0_ch2";
  if (mode === "kurs_org_0") return "org_0";
  return null;
}

function normalizeSelectMode(mode?: GroupShellMode): GroupShellMode {
  if (!mode) return "asosiy";
  if (mode === "kurs") return "kurs_k0_ch1";
  return mode;
}

export default function GroupsPage() {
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

  const [groups, setGroups] = useState<GroupItem[]>([]);
  const [totalCount, setTotalCount] = useState<number | null>(null);
  const [modeCounts, setModeCounts] = useState<ModeCounts | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [searchTerm, setSearchTerm] = useState("");
  const [modeFilter, setModeFilter] = useState<"" | GroupShellMode>("");
  const [updatingChatId, setUpdatingChatId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  // Keshda kurs darslari va ommaviy testlar
  const [lessonsByTrack, setLessonsByTrack] = useState<
    Partial<Record<KursTrackId, KursLessonOption[]>>
  >({});
  const [publicQuizzes, setPublicQuizzes] = useState<PublicQuizOption[] | null>(null);

  // "🔓 Ochiq testlar va Oqim" modali
  const [accessGroup, setAccessGroup] = useState<GroupItem | null>(null);
  const [accessCohortLabel, setAccessCohortLabel] = useState("");
  const [accessAllOpen, setAccessAllOpen] = useState(true);
  const [accessSelectedIds, setAccessSelectedIds] = useState<string[]>([]);
  const [accessLoadingLessons, setAccessLoadingLessons] = useState(false);
  const [accessSaving, setAccessSaving] = useState(false);
  const [accessError, setAccessError] = useState<string | null>(null);

  // "▶️ Test yuborish / boshlash" modali
  const [launchGroup, setLaunchGroup] = useState<GroupItem | null>(null);
  const [launchQuizId, setLaunchQuizId] = useState("");
  const [launchAction, setLaunchAction] = useState<"start" | "announce">("announce");
  const [launchAutoUnlock, setLaunchAutoUnlock] = useState(true);
  const [launchLoadingList, setLaunchLoadingList] = useState(false);
  const [launching, setLaunching] = useState(false);
  const [launchError, setLaunchError] = useState<string | null>(null);

  const abortControllerRef = useRef<AbortController | null>(null);
  const searchSeqRef = useRef<number>(0);
  const isInitialMount = useRef<boolean>(true);

  const loadTrackLessons = async (trackId: KursTrackId): Promise<KursLessonOption[]> => {
    if (lessonsByTrack[trackId]) {
      return lessonsByTrack[trackId]!;
    }
    const res = await fetch(`/api/kurs/darslar?trackId=${encodeURIComponent(trackId)}`);
    if (res.status === 401) {
      router.push("/login");
      return [];
    }
    const data = await res.json().catch(() => null);
    if (res.ok && data?.ok) {
      const list: KursLessonOption[] = data.darslar || [];
      setLessonsByTrack((prev) => ({ ...prev, [trackId]: list }));
      return list;
    }
    throw new Error(data?.message || "Kurs darslarini yuklab bo'lmadi.");
  };

  const loadPublicQuizzes = async (): Promise<PublicQuizOption[]> => {
    if (publicQuizzes) return publicQuizzes;
    const res = await fetch("/api/quizzes");
    if (res.status === 401) {
      router.push("/login");
      return [];
    }
    const data = await res.json().catch(() => null);
    if (res.ok && data?.ok) {
      const list: PublicQuizOption[] = data.quizzes || [];
      setPublicQuizzes(list);
      return list;
    }
    throw new Error(data?.message || "Ommaviy testlarni yuklab bo'lmadi.");
  };

  const fetchGroups = async (
    query: string,
    selectedMode: "" | GroupShellMode,
    cursor?: string | null
  ) => {
    if (cursor) {
      setLoadingMore(true);
    } else {
      setLoading(true);
      setError(null);
    }

    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
    }
    const controller = new AbortController();
    abortControllerRef.current = controller;

    const currentSeq = ++searchSeqRef.current;

    try {
      const params = new URLSearchParams();
      if (query.trim()) params.set("q", query.trim());
      if (selectedMode) params.set("mode", selectedMode);
      if (cursor) params.set("cursor", cursor);
      const queryString = params.toString();
      const url = queryString ? `/api/groups?${queryString}` : "/api/groups";

      const res = await fetch(url, { signal: controller.signal });
      if (currentSeq !== searchSeqRef.current) return;

      if (res.status === 401) {
        router.push("/login");
        return;
      }

      const data = await res.json().catch(() => null);
      if (currentSeq !== searchSeqRef.current) return;

      if (res.ok && data?.ok) {
        if (cursor) {
          setGroups((prev) => [...prev, ...(data.groups || [])]);
        } else {
          setGroups(data.groups || []);
        }
        setTotalCount(typeof data.total === "number" ? data.total : null);
        if (data.modeCounts) {
          setModeCounts(data.modeCounts);
        }
        setNextCursor(data.nextCursor || null);
        setHasMore(Boolean(data.hasMore));
        setError(null);
      } else {
        setError(data?.message || "Guruhlar ro'yxatini yuklashda xatolik yuz berdi.");
      }
    } catch (err: any) {
      if (err.name === "AbortError") return;
      if (currentSeq === searchSeqRef.current) {
        setError("Server bilan bog'lanishda xatolik yuz berdi.");
      }
    } finally {
      if (currentSeq === searchSeqRef.current) {
        setLoading(false);
        setLoadingMore(false);
      }
    }
  };

  useEffect(() => {
    return () => {
      searchSeqRef.current++;
      abortControllerRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (!accessGroup && !launchGroup) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (accessGroup && !accessSaving) setAccessGroup(null);
        if (launchGroup && !launching) setLaunchGroup(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [accessGroup, accessSaving, launchGroup, launching]);

  useEffect(() => {
    if (!isReady) return;

    if (isInitialMount.current) {
      isInitialMount.current = false;
      fetchGroups(searchTerm, modeFilter, null);
      return;
    }

    const timer = setTimeout(() => {
      setGroups([]);
      setNextCursor(null);
      setHasMore(false);
      fetchGroups(searchTerm, modeFilter, null);
    }, 300);

    return () => clearTimeout(timer);
  }, [isReady, searchTerm, modeFilter]);

  const handleSearchChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    abortControllerRef.current?.abort();
    searchSeqRef.current++;
    setGroups([]);
    setNextCursor(null);
    setHasMore(false);
    setTotalCount(null);
    setLoadingMore(false);
    setLoading(true);
    setSearchTerm(e.target.value);
  };

  const handleModeFilterChange = (newMode: "" | GroupShellMode) => {
    if (newMode === modeFilter) return;
    abortControllerRef.current?.abort();
    searchSeqRef.current++;
    setGroups([]);
    setNextCursor(null);
    setHasMore(false);
    setTotalCount(null);
    setLoadingMore(false);
    setLoading(true);
    setModeFilter(newMode);
  };

  const handleGroupModeChange = async (group: GroupItem, nextMode: GroupShellMode) => {
    const currentRawMode: GroupShellMode = group.mode || "asosiy";
    if (nextMode === currentRawMode) return;

    const confirmed = window.confirm(
      `«${group.title}» (${group.chatId}) guruhining rejimini "${GROUP_MODE_LABELS[nextMode]}" ga o'zgartirishni tasdiqlaysizmi?`
    );
    if (!confirmed) return;

    const chatIdKey = String(group.chatId);
    setUpdatingChatId(chatIdKey);
    setError(null);
    setSuccessMsg(null);

    try {
      const res = await fetch(`/api/groups/${encodeURIComponent(chatIdKey)}/mode`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: nextMode }),
      });

      if (res.status === 401) {
        router.push("/login");
        return;
      }

      const data = await res.json().catch(() => null);
      if (res.ok && data?.ok) {
        setGroups((prev) =>
          prev
            .map((item) =>
              String(item.chatId) === chatIdKey
                ? {
                    ...item,
                    mode: nextMode,
                    unlockedQuizIds: data.unlockedQuizIds ?? null,
                  }
                : item
            )
            .filter((item) => {
              if (!modeFilter) return true;
              const m = item.mode || "asosiy";
              if (modeFilter === "kurs_k0_ch1") return m === "kurs_k0_ch1" || m === "kurs";
              return m === modeFilter;
            })
        );
        const matchesFilter =
          !modeFilter ||
          (modeFilter === "kurs_k0_ch1"
            ? nextMode === "kurs_k0_ch1" || nextMode === "kurs"
            : nextMode === modeFilter);
        if (!matchesFilter) {
          setTotalCount((prev) => (typeof prev === "number" ? Math.max(0, prev - 1) : prev));
        }
        setModeCounts((prev) => {
          if (!prev) return prev;
          const prevTrack = resolveModeToTrack(currentRawMode);
          const nextTrack = resolveModeToTrack(nextMode);
          const prevBucket = prevTrack ? "kurs" : currentRawMode === "ochiq_emas" ? "ochiq_emas" : "asosiy";
          const nextBucket = nextTrack ? "kurs" : nextMode === "ochiq_emas" ? "ochiq_emas" : "asosiy";
          const nextTrackCounts = {
            k0_ch1: prev.trackCounts?.k0_ch1 ?? 0,
            k0_ch2: prev.trackCounts?.k0_ch2 ?? 0,
            org_0: prev.trackCounts?.org_0 ?? 0,
          };
          if (prevTrack) nextTrackCounts[prevTrack] = Math.max(0, nextTrackCounts[prevTrack] - 1);
          if (nextTrack) nextTrackCounts[nextTrack] = nextTrackCounts[nextTrack] + 1;

          return {
            asosiy: Math.max(0, prev.asosiy - (prevBucket === "asosiy" ? 1 : 0)) + (nextBucket === "asosiy" ? 1 : 0),
            kurs: Math.max(0, prev.kurs - (prevBucket === "kurs" ? 1 : 0)) + (nextBucket === "kurs" ? 1 : 0),
            ochiq_emas:
              Math.max(0, prev.ochiq_emas - (prevBucket === "ochiq_emas" ? 1 : 0)) +
              (nextBucket === "ochiq_emas" ? 1 : 0),
            trackCounts: nextTrackCounts,
          };
        });
        setSuccessMsg(
          `«${group.title}» guruhi rejimi "${GROUP_MODE_LABELS[nextMode]}" ga o'zgartirildi.`
        );
      } else {
        setError(data?.message || "Guruh rejimini o'zgartirishda xatolik yuz berdi.");
      }
    } catch {
      setError("Server bilan bog'lanishda xatolik yuz berdi.");
    } finally {
      setUpdatingChatId(null);
    }
  };

  const openAccessModal = async (group: GroupItem) => {
    const trackId = resolveModeToTrack(group.mode);
    if (!trackId) return;
    setAccessGroup(group);
    setAccessCohortLabel(group.cohortLabel || "");
    const hasCustomList = Array.isArray(group.unlockedQuizIds);
    setAccessAllOpen(!hasCustomList);
    setAccessSelectedIds(hasCustomList ? [...(group.unlockedQuizIds || [])] : []);
    setAccessError(null);

    if (!lessonsByTrack[trackId]) {
      setAccessLoadingLessons(true);
      try {
        await loadTrackLessons(trackId);
      } catch (err: any) {
        setAccessError(err?.message || "Darslar ro'yxatini yuklab bo'lmadi.");
      } finally {
        setAccessLoadingLessons(false);
      }
    }
  };

  const toggleQuizInAccessModal = (quizId: string) => {
    setAccessSelectedIds((prev) =>
      prev.includes(quizId) ? prev.filter((id) => id !== quizId) : [...prev, quizId]
    );
  };

  const applyQuickRangeInAccessModal = (maxCount: number | "all" | "clear" | "next") => {
    if (!accessGroup) return;
    const trackId = resolveModeToTrack(accessGroup.mode);
    if (!trackId) return;
    const available = (lessonsByTrack[trackId] || []).filter((l) => l.faol !== false);
    const darsItems = available.filter((l) => l.tur === "dars").sort((a, b) => a.dars - b.dars);

    setAccessAllOpen(false);
    if (maxCount === "clear") {
      setAccessSelectedIds([]);
      return;
    }
    if (maxCount === "all") {
      setAccessSelectedIds(available.map((l) => l.quizId));
      return;
    }
    if (maxCount === "next") {
      const nextUnselected = darsItems.find((l) => !accessSelectedIds.includes(l.quizId));
      if (nextUnselected) {
        setAccessSelectedIds((prev) => [...prev, nextUnselected.quizId]);
      }
      return;
    }
    const nonDarsSelected = accessSelectedIds.filter((id) => {
      const found = available.find((l) => l.quizId === id);
      return found && found.tur !== "dars";
    });
    const nextDarsIds = darsItems.slice(0, maxCount).map((l) => l.quizId);
    setAccessSelectedIds(Array.from(new Set([...nextDarsIds, ...nonDarsSelected])));
  };

  const handleSaveAccessConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accessGroup) return;
    setAccessSaving(true);
    setAccessError(null);
    setError(null);
    setSuccessMsg(null);

    const chatIdKey = String(accessGroup.chatId);
    const payload = {
      cohortLabel: accessCohortLabel.trim() ? accessCohortLabel.trim() : null,
      unlockedQuizIds: accessAllOpen ? null : accessSelectedIds,
    };

    try {
      const res = await fetch(`/api/groups/${encodeURIComponent(chatIdKey)}/access`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (res.status === 401) {
        router.push("/login");
        return;
      }
      const data = await res.json().catch(() => null);
      if (res.ok && data?.ok) {
        setGroups((prev) =>
          prev.map((g) =>
            String(g.chatId) === chatIdKey
              ? {
                  ...g,
                  cohortLabel: data.cohortLabel ?? null,
                  unlockedQuizIds: data.unlockedQuizIds ?? null,
                }
              : g
          )
        );
        setAccessGroup(null);
        setSuccessMsg(
          `«${accessGroup.title}» guruhi uchun ochiq testlar sozlamasi saqlandi (${
            data.unlockedQuizIds === null
              ? "barcha testlar ochiq"
              : `${data.unlockedQuizIds.length} ta test ochiq`
          }).`
        );
      } else {
        setAccessError(data?.message || "Ochiq testlar sozlamasini saqlashda xatolik yuz berdi.");
      }
    } catch {
      setAccessError("Server bilan bog'lanishda xatolik yuz berdi.");
    } finally {
      setAccessSaving(false);
    }
  };

  const openLaunchModal = async (group: GroupItem) => {
    setLaunchGroup(group);
    setLaunchError(null);
    setLaunchAction("announce");
    setLaunchAutoUnlock(true);
    setLaunchQuizId("");

    const trackId = resolveModeToTrack(group.mode);
    setLaunchLoadingList(true);
    try {
      if (trackId) {
        const list = await loadTrackLessons(trackId);
        const activeList = list.filter((l) => l.faol !== false);
        const unlockedSet = Array.isArray(group.unlockedQuizIds)
          ? new Set(group.unlockedQuizIds)
          : null;
        const firstChoice = unlockedSet
          ? activeList.find((l) => unlockedSet.has(l.quizId)) || activeList[0]
          : activeList[0];
        if (firstChoice) setLaunchQuizId(firstChoice.quizId);
      } else {
        const list = await loadPublicQuizzes();
        if (list[0]) setLaunchQuizId(list[0].id);
      }
    } catch (err: any) {
      setLaunchError(err?.message || "Testlar ro'yxatini yuklab bo'lmadi.");
    } finally {
      setLaunchLoadingList(false);
    }
  };

  const handleLaunchQuizSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!launchGroup || !launchQuizId) {
      setLaunchError("Boshlanadigan testni tanlang.");
      return;
    }

    setLaunching(true);
    setLaunchError(null);
    setError(null);
    setSuccessMsg(null);

    const chatIdKey = String(launchGroup.chatId);
    try {
      const res = await fetch(`/api/groups/${encodeURIComponent(chatIdKey)}/start-quiz`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          quizId: launchQuizId,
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
        if (
          launchAutoUnlock &&
          Array.isArray(launchGroup.unlockedQuizIds) &&
          !launchGroup.unlockedQuizIds.includes(launchQuizId)
        ) {
          setGroups((prev) =>
            prev.map((g) =>
              String(g.chatId) === chatIdKey && Array.isArray(g.unlockedQuizIds)
                ? { ...g, unlockedQuizIds: [...g.unlockedQuizIds, launchQuizId] }
                : g
            )
          );
        }
        setLaunchGroup(null);
        setSuccessMsg(`«${launchGroup.title}»: ${data.message}`);
      } else {
        setLaunchError(data?.message || "Guruhda testni yuborishda xatolik yuz berdi.");
      }
    } catch {
      setLaunchError("Server bilan bog'lanishda xatolik yuz berdi.");
    } finally {
      setLaunching(false);
    }
  };

  const handleLoadMore = () => {
    if (nextCursor && !loadingMore) {
      fetchGroups(searchTerm, modeFilter, nextCursor);
    }
  };

  const formatDate = (isoString?: string) => {
    if (!isoString) return "—";
    try {
      const d = new Date(isoString);
      return d.toLocaleString("uz-UZ", {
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

  const allModesTotal = modeCounts
    ? modeCounts.asosiy + modeCounts.kurs + modeCounts.ochiq_emas
    : null;

  const accessTrackId = accessGroup ? resolveModeToTrack(accessGroup.mode) : null;
  const accessLessons = accessTrackId ? lessonsByTrack[accessTrackId] || [] : [];

  const launchTrackId = launchGroup ? resolveModeToTrack(launchGroup.mode) : null;
  const launchKursLessons = launchTrackId
    ? (lessonsByTrack[launchTrackId] || []).filter((l) => l.faol !== false)
    : [];
  const isSelectedLaunchQuizLocked =
    Boolean(launchTrackId) &&
    Array.isArray(launchGroup?.unlockedQuizIds) &&
    Boolean(launchQuizId) &&
    !launchGroup!.unlockedQuizIds!.includes(launchQuizId);

  return (
    <div className="app-layout">
      <Sidebar isOpen={sidebarOpen} onClose={() => setSidebarOpen(false)} />

      <div className="main-content">
        <Header
          title="Guruhlar va Kurs Oqimlari"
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
          <div className="content-card">
            <div className="card-header">
              <div>
                <h3 className="card-title">
                  {searchTerm ? "Qidiruv natijalari" : "Mavjud Guruhlar"}
                  {totalCount !== null ? ` (Jami: ${totalCount})` : ` (${groups.length}${hasMore ? "+" : ""})`}
                </h3>
                <p style={{ fontSize: "0.8rem", color: "var(--text-secondary)" }}>
                  Har bir kurs guruhiga alohida oqim yorlig&apos;i va ochiq darslar ro&apos;yxatini belgilang — guruh a&apos;zolari shaxsiy chatda ham faqat o&apos;z guruhiga ochilgan darslarni ko&apos;radi.
                </p>
              </div>

              <div className="search-box">
                <span className="search-icon">🔍</span>
                <input
                  type="text"
                  placeholder="Aniq ID yoki nomining boshi bo'yicha qidiruv..."
                  value={searchTerm}
                  onChange={handleSearchChange}
                  className="search-input"
                  style={{ minWidth: "290px" }}
                />
              </div>
            </div>

            <div className="filter-strip">
              <span style={{ fontSize: "0.8rem", color: "var(--text-secondary)", marginRight: "0.25rem" }}>
                Rejim bo&apos;yicha:
              </span>
              <button
                type="button"
                onClick={() => handleModeFilterChange("")}
                className={`btn ${modeFilter === "" ? "btn-primary" : "btn-outline"}`}
                style={{ fontSize: "0.78rem", padding: "0.35rem 0.75rem" }}
              >
                Barchasi{allModesTotal !== null ? ` (${allModesTotal})` : ""}
              </button>
              <button
                type="button"
                onClick={() => handleModeFilterChange("asosiy")}
                className={`btn ${modeFilter === "asosiy" ? "btn-primary" : "btn-outline"}`}
                style={{ fontSize: "0.78rem", padding: "0.35rem 0.75rem" }}
              >
                🟢 Asosiy{modeCounts ? ` (${modeCounts.asosiy})` : ""}
              </button>
              <button
                type="button"
                onClick={() => handleModeFilterChange("kurs_k0_ch1")}
                className={`btn ${modeFilter === "kurs_k0_ch1" ? "btn-primary" : "btn-outline"}`}
                style={{ fontSize: "0.78rem", padding: "0.35rem 0.75rem" }}
              >
                📘 0 dan (1-ch)
                {modeCounts?.trackCounts ? ` (${modeCounts.trackCounts.k0_ch1})` : ""}
              </button>
              <button
                type="button"
                onClick={() => handleModeFilterChange("kurs_k0_ch2")}
                className={`btn ${modeFilter === "kurs_k0_ch2" ? "btn-primary" : "btn-outline"}`}
                style={{ fontSize: "0.78rem", padding: "0.35rem 0.75rem" }}
              >
                📗 0 dan (2-ch)
                {modeCounts?.trackCounts ? ` (${modeCounts.trackCounts.k0_ch2})` : ""}
              </button>
              <button
                type="button"
                onClick={() => handleModeFilterChange("kurs_org_0")}
                className={`btn ${modeFilter === "kurs_org_0" ? "btn-primary" : "btn-outline"}`}
                style={{ fontSize: "0.78rem", padding: "0.35rem 0.75rem" }}
              >
                🧪 Organik 0 dan
                {modeCounts?.trackCounts ? ` (${modeCounts.trackCounts.org_0})` : ""}
              </button>
              <button
                type="button"
                onClick={() => handleModeFilterChange("ochiq_emas")}
                className={`btn ${modeFilter === "ochiq_emas" ? "btn-primary" : "btn-outline"}`}
                style={{ fontSize: "0.78rem", padding: "0.35rem 0.75rem" }}
              >
                ⚪ O&apos;chirilgan{modeCounts ? ` (${modeCounts.ochiq_emas})` : ""}
              </button>
            </div>

            {error && <div className="alert alert-danger" style={{ margin: "1rem" }}>{error}</div>}
            {successMsg && <div className="alert alert-success" style={{ margin: "1rem" }}>{successMsg}</div>}

            <div className="table-responsive">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Guruh Nomi</th>
                    <th>Chat ID</th>
                    <th>Qobiq Rejimi (Mode)</th>
                    <th>Oqim & Ochiq Testlar</th>
                    <th>Bot Holati</th>
                    <th>A&apos;zolar</th>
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
                  ) : groups.length === 0 ? (
                    <tr>
                      <td colSpan={7} style={{ textAlign: "center", padding: "2rem", color: "var(--text-muted)" }}>
                        {searchTerm || modeFilter
                          ? "Tanlangan filtr bo'yicha hech qanday guruh topilmadi."
                          : "Hozircha guruhlar mavjud emas."}
                      </td>
                    </tr>
                  ) : (
                    groups.map((group) => {
                      const selectMode = normalizeSelectMode(group.mode);
                      const groupTrack = resolveModeToTrack(group.mode);
                      const isUpdating = updatingChatId === String(group.chatId);
                      const canLaunch =
                        group.status === "active" &&
                        selectMode !== "ochiq_emas" &&
                        Number(group.chatId) < 0;

                      return (
                        <tr key={String(group.chatId)}>
                          <td>
                            <div style={{ fontWeight: 600 }}>{group.title}</div>
                            <div style={{ fontSize: "0.73rem", color: "var(--text-muted)" }}>
                              Oxirgi faollik: {formatDate(group.lastActivity)}
                            </div>
                          </td>
                          <td>
                            <code>{group.chatId}</code>
                          </td>
                          <td>
                            <select
                              value={selectMode}
                              disabled={isUpdating}
                              onChange={(e) =>
                                handleGroupModeChange(group, e.target.value as GroupShellMode)
                              }
                              className="form-input"
                              style={{
                                padding: "0.35rem 0.6rem",
                                fontSize: "0.8rem",
                                width: "auto",
                                minWidth: "240px",
                              }}
                            >
                              <option value="asosiy">🟢 Asosiy (@jdaquizkod ommaviy)</option>
                              <option value="kurs_k0_ch1">📘 Kurs: Kimyo 0 dan (1-bo&apos;lim)</option>
                              <option value="kurs_k0_ch2">📗 Kurs: Kimyo 0 dan (2-bo&apos;lim)</option>
                              <option value="kurs_org_0">🧪 Kurs: Organik kimyo 0 dan</option>
                              <option value="ochiq_emas">⚪ O&apos;chirilgan (javob bermaydi)</option>
                            </select>
                          </td>
                          <td>
                            {groupTrack ? (
                              <div style={{ display: "flex", flexDirection: "column", gap: "4px", alignItems: "flex-start" }}>
                                {group.cohortLabel && (
                                  <span className="badge badge-next" style={{ fontSize: "0.73rem" }}>
                                    🏷 {group.cohortLabel}
                                  </span>
                                )}
                                {Array.isArray(group.unlockedQuizIds) ? (
                                  <span className="badge badge-warning" style={{ fontSize: "0.74rem" }}>
                                    🎯 {group.unlockedQuizIds.length} ta test ochiq
                                  </span>
                                ) : (
                                  <span className="badge badge-success" style={{ fontSize: "0.74rem" }}>
                                    🔓 Barchasi ochiq
                                  </span>
                                )}
                              </div>
                            ) : (
                              <span style={{ fontSize: "0.78rem", color: "var(--text-muted)" }}>—</span>
                            )}
                          </td>
                          <td>
                            {group.status === "active" ? (
                              <span className="badge badge-success">Faol</span>
                            ) : group.status === "kicked" ? (
                              <span className="badge badge-danger">Haydalgan</span>
                            ) : group.status === "unknown" ? (
                              <span className="badge badge-warning">Aniqlanmagan</span>
                            ) : (
                              <span className="badge badge-warning">Chiqib ketgan</span>
                            )}
                          </td>
                          <td>
                            {group.memberCount !== null && group.memberCount !== undefined ? (
                              group.memberCount
                            ) : (
                              <span style={{ color: "var(--text-muted)", fontStyle: "italic" }}>—</span>
                            )}
                          </td>
                          <td>
                            <div style={{ display: "flex", gap: "0.4rem", flexWrap: "wrap" }}>
                              {groupTrack && (
                                <button
                                  type="button"
                                  onClick={() => openAccessModal(group)}
                                  className="btn btn-outline"
                                  style={{ fontSize: "0.75rem", padding: "0.3rem 0.6rem" }}
                                >
                                  🔓 Ochiq testlar
                                </button>
                              )}
                              {canLaunch && (
                                <button
                                  type="button"
                                  onClick={() => openLaunchModal(group)}
                                  className="btn btn-primary"
                                  style={{ fontSize: "0.75rem", padding: "0.3rem 0.6rem" }}
                                >
                                  ▶️ Test yuborish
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

            {hasMore && !loading && (
              <div style={{ padding: "1rem", textAlign: "center", borderTop: "1px solid var(--border-color)" }}>
                <button
                  onClick={handleLoadMore}
                  className="btn btn-outline"
                  disabled={loadingMore}
                >
                  {loadingMore ? "⏳ Yuklanmoqda..." : "Keyingi sahifani yuklash ⬇️"}
                </button>
              </div>
            )}
          </div>
        </main>
      </div>

      {/* 1. Ochiq testlar va Oqim yorlig'i modali */}
      {accessGroup && accessTrackId && (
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
              maxWidth: "700px",
              width: "100%",
              maxHeight: "90vh",
              overflowY: "auto",
              padding: "1.25rem 1.5rem",
            }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "0.85rem" }}>
              <div>
                <h3 style={{ fontSize: "1.05rem", fontWeight: 700 }}>
                  🔓 Ochiq testlar sozlamasi — {accessGroup.title}
                </h3>
                <div style={{ fontSize: "0.78rem", color: "var(--text-secondary)", marginTop: "2px" }}>
                  {getTrackUiMeta(accessTrackId).icon} {getTrackUiMeta(accessTrackId).title} · Chat ID: <code>{accessGroup.chatId}</code>
                </div>
              </div>
              <button
                type="button"
                disabled={accessSaving}
                onClick={() => setAccessGroup(null)}
                style={{ background: "none", border: "none", color: "var(--text-secondary)", fontSize: "1.2rem", cursor: "pointer" }}
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleSaveAccessConfig} style={{ display: "flex", flexDirection: "column", gap: "0.95rem" }}>
              {accessError && (
                <div className="alert alert-danger" style={{ marginBottom: 0 }}>
                  {accessError}
                </div>
              )}

              <div>
                <label className="form-label" htmlFor="cohortLabelInput">
                  🏷 Oqim yorlig&apos;i (ixtiyoriy — bot menyusi va analitikada ko&apos;rinadi)
                </label>
                <input
                  id="cohortLabelInput"
                  type="text"
                  maxLength={80}
                  placeholder="Masalan: Dekabr oqimi (yangi guruh)"
                  className="form-input"
                  value={accessCohortLabel}
                  onChange={(e) => setAccessCohortLabel(e.target.value)}
                />
              </div>

              <div
                style={{
                  display: "flex",
                  gap: "0.6rem",
                  flexWrap: "wrap",
                  padding: "0.75rem",
                  background: "var(--bg-primary)",
                  borderRadius: "var(--radius-sm)",
                  border: "1px solid var(--border-color)",
                }}
              >
                <button
                  type="button"
                  onClick={() => setAccessAllOpen(true)}
                  className={`btn ${accessAllOpen ? "btn-primary" : "btn-outline"}`}
                  style={{ fontSize: "0.8rem" }}
                >
                  🔓 Barcha testlar ochiq (cheklovsiz)
                </button>
                <button
                  type="button"
                  onClick={() => setAccessAllOpen(false)}
                  className={`btn ${!accessAllOpen ? "btn-primary" : "btn-outline"}`}
                  style={{ fontSize: "0.8rem" }}
                >
                  🎯 Faqat tanlangan testlar ochiq ({accessSelectedIds.length} ta)
                </button>
              </div>

              {!accessAllOpen && (
                <>
                  <div style={{ display: "flex", gap: "0.4rem", flexWrap: "wrap", alignItems: "center" }}>
                    <span style={{ fontSize: "0.78rem", color: "var(--text-secondary)" }}>Tezkor belgilash:</span>
                    <button
                      type="button"
                      onClick={() => applyQuickRangeInAccessModal("next")}
                      className="btn btn-primary"
                      style={{ fontSize: "0.75rem", padding: "0.28rem 0.6rem" }}
                    >
                      ➕ +1 keyingi dars
                    </button>
                    {[1, 3, 5, 8, 12].map((n) => (
                      <button
                        key={n}
                        type="button"
                        onClick={() => applyQuickRangeInAccessModal(n)}
                        className="btn btn-outline"
                        style={{ fontSize: "0.75rem", padding: "0.28rem 0.55rem" }}
                      >
                        Dastlabki {n} ta dars
                      </button>
                    ))}
                    <button
                      type="button"
                      onClick={() => applyQuickRangeInAccessModal("all")}
                      className="btn btn-outline"
                      style={{ fontSize: "0.75rem", padding: "0.28rem 0.55rem" }}
                    >
                      Barchasi
                    </button>
                    <button
                      type="button"
                      onClick={() => applyQuickRangeInAccessModal("clear")}
                      className="btn btn-outline"
                      style={{ fontSize: "0.75rem", padding: "0.28rem 0.55rem" }}
                    >
                      Tozalash
                    </button>
                  </div>

                  {accessLoadingLessons ? (
                    <div style={{ padding: "1.5rem", textAlign: "center" }}>⏳ Darslar yuklanmoqda...</div>
                  ) : accessLessons.length === 0 ? (
                    <div className="alert alert-info" style={{ marginBottom: 0 }}>
                      Ushbu bo&apos;limda hozircha yuklangan darslar yo&apos;q.
                    </div>
                  ) : (
                    <div style={{ display: "flex", flexDirection: "column", gap: "0.85rem" }}>
                      {KURS_CONTENT_TYPES_UI.map((turMeta) => {
                        const items = accessLessons.filter((l) => l.tur === turMeta.id);
                        if (items.length === 0) return null;
                        return (
                          <div
                            key={turMeta.id}
                            style={{
                              border: "1px solid var(--border-color)",
                              borderRadius: "var(--radius-sm)",
                              padding: "0.75rem",
                            }}
                          >
                            <div style={{ fontWeight: 600, fontSize: "0.85rem", marginBottom: "0.5rem" }}>
                              {turMeta.icon} {turMeta.label} ({items.filter((i) => accessSelectedIds.includes(i.quizId)).length}/{items.length})
                            </div>
                            <div
                              style={{
                                display: "grid",
                                gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 240px), 1fr))",
                                gap: "0.45rem",
                              }}
                            >
                              {items.map((lesson) => {
                                const checked = accessSelectedIds.includes(lesson.quizId);
                                return (
                                  <label
                                    key={lesson.quizId}
                                    style={{
                                      display: "flex",
                                      alignItems: "flex-start",
                                      gap: "0.5rem",
                                      padding: "0.45rem 0.6rem",
                                      borderRadius: "6px",
                                      cursor: "pointer",
                                      border: checked
                                        ? "1px solid var(--primary)"
                                        : "1px solid var(--border-color)",
                                      background: checked ? "rgba(56, 189, 248, 0.08)" : "transparent",
                                      opacity: lesson.faol === false ? 0.55 : 1,
                                      fontSize: "0.8rem",
                                    }}
                                  >
                                    <input
                                      type="checkbox"
                                      checked={checked}
                                      onChange={() => toggleQuizInAccessModal(lesson.quizId)}
                                      style={{ marginTop: "3px" }}
                                    />
                                    <div>
                                      <div style={{ fontWeight: 600 }}>
                                        {lesson.dars}-{lesson.tur}: {lesson.mavzu}
                                      </div>
                                      <div style={{ fontSize: "0.72rem", color: "var(--text-muted)" }}>
                                        <code>{lesson.quizId}</code> · {lesson.testlarSoni} savol
                                        {lesson.faol === false ? " · (yashirin)" : ""}
                                      </div>
                                    </div>
                                  </label>
                                );
                              })}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </>
              )}

              <div style={{ fontSize: "0.76rem", color: "var(--text-muted)" }}>
                ℹ️ Eslatma: O&apos;quvchi guruh ichida ham, bot shaxsiy chatida ham, <code>@inline</code> qidiruvda ham faqat shu yerda ochilgan testlarni ko&apos;ra oladi.
              </div>

              <div style={{ display: "flex", justifyContent: "flex-end", gap: "0.7rem" }}>
                <button
                  type="button"
                  disabled={accessSaving}
                  onClick={() => setAccessGroup(null)}
                  className="btn btn-outline"
                >
                  Bekor qilish
                </button>
                <button type="submit" disabled={accessSaving} className="btn btn-primary">
                  {accessSaving ? "⏳ Saqlanmoqda..." : "💾 Saqlash"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* 2. Guruhga 1-klikda test yuborish / boshlash modali */}
      {launchGroup && (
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
              maxWidth: "540px",
              width: "100%",
              padding: "1.25rem 1.5rem",
            }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "0.85rem" }}>
              <div>
                <h3 style={{ fontSize: "1.05rem", fontWeight: 700 }}>
                  ▶️ Guruhga test yuborish — {launchGroup.title}
                </h3>
                <div style={{ fontSize: "0.78rem", color: "var(--text-secondary)" }}>
                  Rejim: {GROUP_MODE_LABELS[normalizeSelectMode(launchGroup.mode)]}
                </div>
              </div>
              <button
                type="button"
                disabled={launching}
                onClick={() => setLaunchGroup(null)}
                style={{ background: "none", border: "none", color: "var(--text-secondary)", fontSize: "1.2rem", cursor: "pointer" }}
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleLaunchQuizSubmit} style={{ display: "flex", flexDirection: "column", gap: "0.9rem" }}>
              {launchError && (
                <div className="alert alert-danger" style={{ marginBottom: 0 }}>
                  {launchError}
                </div>
              )}

              <div>
                <label className="form-label" htmlFor="launchQuizSelect">
                  Tanlangan test
                </label>
                {launchLoadingList ? (
                  <div style={{ padding: "0.75rem", fontSize: "0.85rem" }}>⏳ Testlar ro&apos;yxati yuklanmoqda...</div>
                ) : launchTrackId ? (
                  <select
                    id="launchQuizSelect"
                    className="form-input"
                    value={launchQuizId}
                    onChange={(e) => setLaunchQuizId(e.target.value)}
                  >
                    {launchKursLessons.length === 0 && <option value="">Faol kurs testlari topilmadi</option>}
                    {launchKursLessons.map((l) => {
                      const locked =
                        Array.isArray(launchGroup.unlockedQuizIds) &&
                        !launchGroup.unlockedQuizIds.includes(l.quizId);
                      return (
                        <option key={l.quizId} value={l.quizId}>
                          {locked ? "🔒 " : "🔓 "}
                          {getContentTypeUiMeta(l.tur).icon} {l.dars}-{l.tur}: {l.mavzu} ({l.testlarSoni} ta)
                        </option>
                      );
                    })}
                  </select>
                ) : (
                  <select
                    id="launchQuizSelect"
                    className="form-input"
                    value={launchQuizId}
                    onChange={(e) => setLaunchQuizId(e.target.value)}
                  >
                    {(publicQuizzes || []).map((q) => (
                      <option key={q.id} value={q.id}>
                        [{q.id}] {q.title} ({q.questionsCount} savol)
                      </option>
                    ))}
                  </select>
                )}
              </div>

              <div>
                <label className="form-label">Yuborish usuli</label>
                <div style={{ display: "flex", flexDirection: "column", gap: "0.45rem" }}>
                  <label style={{ display: "flex", alignItems: "center", gap: "0.5rem", fontSize: "0.85rem", cursor: "pointer" }}>
                    <input
                      type="radio"
                      name="launchAction"
                      checked={launchAction === "announce"}
                      onChange={() => setLaunchAction("announce")}
                    />
                    <span>📣 <b>E&apos;lon kartochkasi yuborish</b> — guruhga «▶️ Testni boshlash» tugmali chiroyli e&apos;lon tushadi</span>
                  </label>
                  <label style={{ display: "flex", alignItems: "center", gap: "0.5rem", fontSize: "0.85rem", cursor: "pointer" }}>
                    <input
                      type="radio"
                      name="launchAction"
                      checked={launchAction === "start"}
                      onChange={() => setLaunchAction("start")}
                    />
                    <span>▶️ <b>Darhol viktorina (poll) boshlash</b> — savollar hoziroq ketma-ket yuboriladi</span>
                  </label>
                </div>
              </div>

              {isSelectedLaunchQuizLocked && (
                <label
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: "0.5rem",
                    padding: "0.6rem 0.75rem",
                    borderRadius: "var(--radius-sm)",
                    background: "rgba(245, 158, 11, 0.12)",
                    border: "1px solid rgba(245, 158, 11, 0.4)",
                    fontSize: "0.82rem",
                    cursor: "pointer",
                  }}
                >
                  <input
                    type="checkbox"
                    checked={launchAutoUnlock}
                    onChange={(e) => setLaunchAutoUnlock(e.target.checked)}
                  />
                  <span>🔓 Ushbu test hozir guruhda qulflangan — avtomatik ochiq testlar ro&apos;yxatiga qo&apos;shib yuborilsin</span>
                </label>
              )}

              <div style={{ display: "flex", justifyContent: "flex-end", gap: "0.7rem", marginTop: "0.25rem" }}>
                <button
                  type="button"
                  disabled={launching}
                  onClick={() => setLaunchGroup(null)}
                  className="btn btn-outline"
                >
                  Yopish
                </button>
                <button type="submit" disabled={launching || !launchQuizId} className="btn btn-primary">
                  {launching
                    ? "⏳ Yuborilmoqda..."
                    : launchAction === "announce"
                    ? "📣 E'lon yuborish"
                    : "▶️ Testni boshlash"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
