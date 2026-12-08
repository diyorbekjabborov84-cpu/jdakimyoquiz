"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import Sidebar from "@/components/Sidebar";
import Header from "@/components/Header";
import SessionWarmupBanner from "@/components/SessionWarmupBanner";
import { useAdminSession } from "@/lib/useAdminSession";
import { getTrackUiMeta, KURS_TRACKS_UI, KursTrackId } from "@/lib/kursMeta";

interface KursParticipant {
  userId: number | string;
  ism: string;
  username?: string;
  qoshgan?: string;
  manba?: "guruh" | "admin";
  bloklangan: boolean;
  tracks?: KursTrackId[];
  cohortGroupId?: number | null;
  qoshilgan?: string;
  qoshilganVaqt?: string;
}

interface CourseGroupItem {
  chatId: number;
  title: string;
  mode?: string;
  cohortLabel?: string | null;
  unlockedQuizIds?: string[] | null;
}

export default function KursIshtirokchilariPage() {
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

  const [participants, setParticipants] = useState<KursParticipant[]>([]);
  const [totalCount, setTotalCount] = useState<number | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [searchTerm, setSearchTerm] = useState("");
  const [trackFilter, setTrackFilter] = useState<"" | KursTrackId>("");

  // Qo'shish formasi
  const [newUserId, setNewUserId] = useState("");
  const [newIsm, setNewIsm] = useState("");
  const [newTracks, setNewTracks] = useState<KursTrackId[]>(["k0_ch1"]);
  const [newCohortGroupId, setNewCohortGroupId] = useState<string>("");
  const [courseGroups, setCourseGroups] = useState<CourseGroupItem[]>([]);
  const [adding, setAdding] = useState(false);
  const [actionUserId, setActionUserId] = useState<string | null>(null);

  // Bo'limlarni tahrirlash modali
  const [editingItem, setEditingItem] = useState<KursParticipant | null>(null);
  const [editIsm, setEditIsm] = useState("");
  const [editTracks, setEditTracks] = useState<KursTrackId[]>(["k0_ch1"]);
  const [editCohortGroupId, setEditCohortGroupId] = useState<string>("");
  const [savingEdit, setSavingEdit] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);

  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const abortControllerRef = useRef<AbortController | null>(null);
  const searchSeqRef = useRef<number>(0);
  const isInitialMount = useRef<boolean>(true);

  const fetchParticipants = async (
    query: string,
    selectedTrack: "" | KursTrackId,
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
      if (selectedTrack) params.set("trackId", selectedTrack);
      if (cursor) params.set("cursor", cursor);
      const queryString = params.toString();
      const url = queryString
        ? `/api/kurs/ishtirokchilar?${queryString}`
        : "/api/kurs/ishtirokchilar";

      const res = await fetch(url, { signal: controller.signal });
      if (currentSeq !== searchSeqRef.current) return;

      if (res.status === 401) {
        router.push("/login");
        return;
      }

      const data = await res.json().catch(() => null);
      if (currentSeq !== searchSeqRef.current) return;

      if (res.ok && data?.ok) {
        const list = data.items || data.ishtirokchilar || [];
        if (cursor) {
          setParticipants((prev) => [...prev, ...list]);
        } else {
          setParticipants(list);
        }
        setTotalCount(typeof data.total === "number" ? data.total : null);
        setNextCursor(data.nextCursor || null);
        setHasMore(Boolean(data.hasMore));
        setError(null);
      } else {
        setError(data?.message || "Ishtirokchilar ro'yxatini yuklashda xatolik yuz berdi.");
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
    if (!isReady) return;
    fetch("/api/groups?limit=100")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d?.ok && Array.isArray(d.groups)) {
          setCourseGroups(
            d.groups.filter(
              (g: any) =>
                Number(g.chatId) < 0 &&
                (g.mode === "kurs" ||
                  g.mode === "kurs_k0_ch1" ||
                  g.mode === "kurs_k0_ch2" ||
                  g.mode === "kurs_org_0")
            )
          );
        }
      })
      .catch(() => {});

    if (isInitialMount.current) {
      isInitialMount.current = false;
      fetchParticipants(searchTerm, trackFilter, null);
      return;
    }

    const timer = setTimeout(() => {
      setParticipants([]);
      setNextCursor(null);
      setHasMore(false);
      fetchParticipants(searchTerm, trackFilter, null);
    }, 300);

    return () => clearTimeout(timer);
  }, [isReady, searchTerm, trackFilter]);

  const handleSearchChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    abortControllerRef.current?.abort();
    searchSeqRef.current++;
    setParticipants([]);
    setNextCursor(null);
    setHasMore(false);
    setTotalCount(null);
    setLoadingMore(false);
    setLoading(true);
    setSearchTerm(e.target.value);
  };

  const handleTrackFilterChange = (nextTrack: "" | KursTrackId) => {
    if (nextTrack === trackFilter) return;
    abortControllerRef.current?.abort();
    searchSeqRef.current++;
    setParticipants([]);
    setNextCursor(null);
    setHasMore(false);
    setTotalCount(null);
    setLoadingMore(false);
    setLoading(true);
    setTrackFilter(nextTrack);
  };

  const toggleTrackInList = (list: KursTrackId[], trackId: KursTrackId): KursTrackId[] => {
    if (list.includes(trackId)) {
      return list.filter((t) => t !== trackId);
    }
    return [...list, trackId];
  };

  useEffect(() => {
    if (!editingItem) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !savingEdit) setEditingItem(null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [editingItem, savingEdit]);

  const handleAddParticipant = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedId = newUserId.trim();
    const numId = Number(trimmedId);
    if (!/^\d+$/.test(trimmedId) || !Number.isSafeInteger(numId) || numId <= 0) {
      setError("Telegram User ID musbat butun son bo'lishi kerak.");
      return;
    }
    if (newTracks.length === 0) {
      setError("Kamida bitta kurs bo'limini tanlang.");
      return;
    }

    setAdding(true);
    setError(null);
    setSuccessMsg(null);

    try {
      const res = await fetch("/api/kurs/ishtirokchilar", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          userId: numId,
          ism: newIsm.trim() || undefined,
          tracks: newTracks,
          cohortGroupId: newCohortGroupId ? Number(newCohortGroupId) : null,
        }),
      });

      if (res.status === 401) {
        router.push("/login");
        return;
      }

      const data = await res.json().catch(() => null);
      if (res.ok && data?.ok) {
        setNewUserId("");
        setNewIsm("");
        setNewCohortGroupId("");
        setSuccessMsg(`Ishtirokchi (${trimmedId}) muvaffaqiyatli qo'shildi.`);
        void fetchParticipants(searchTerm, trackFilter, null);
      } else {
        setError(data?.message || "Ishtirokchini qo'shishda xatolik yuz berdi.");
      }
    } catch {
      setError("Server bilan bog'lanishda xatolik yuz berdi.");
    } finally {
      setAdding(false);
    }
  };

  const openEditModal = (item: KursParticipant) => {
    setEditError(null);
    setEditingItem(item);
    setEditIsm(item.ism || "");
    setEditTracks(
      Array.isArray(item.tracks) && item.tracks.length > 0 ? [...item.tracks] : ["k0_ch1"]
    );
    setEditCohortGroupId(item.cohortGroupId ? String(item.cohortGroupId) : "");
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingItem) return;
    if (editTracks.length === 0) {
      setEditError("Ishtirokchi uchun kamida bitta kurs bo'limi belgilangan bo'lishi kerak.");
      return;
    }

    const userIdStr = String(editingItem.userId);
    setSavingEdit(true);
    setEditError(null);
    setError(null);
    setSuccessMsg(null);

    try {
      const res = await fetch(`/api/kurs/ishtirokchilar/${encodeURIComponent(userIdStr)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ism: editIsm.trim(),
          tracks: editTracks,
          cohortGroupId: editCohortGroupId ? Number(editCohortGroupId) : null,
        }),
      });
      if (res.status === 401) {
        router.push("/login");
        return;
      }
      const data = await res.json().catch(() => null);
      if (res.ok && data?.ok) {
        const updatedTracks: KursTrackId[] =
          Array.isArray(data.participant?.tracks) && data.participant.tracks.length > 0
            ? data.participant.tracks
            : editTracks;
        const nextCohort =
          data.participant?.cohortGroupId !== undefined
            ? data.participant.cohortGroupId
            : editCohortGroupId
            ? Number(editCohortGroupId)
            : null;
        const staysInView = !trackFilter || updatedTracks.includes(trackFilter);
        setParticipants((prev) =>
          prev
            .map((p) =>
              String(p.userId) === userIdStr
                ? {
                    ...p,
                    ism: data.participant?.ism ?? editIsm.trim(),
                    tracks: updatedTracks,
                    cohortGroupId: nextCohort,
                  }
                : p
            )
            .filter((p) => !trackFilter || (p.tracks || ["k0_ch1"]).includes(trackFilter))
        );
        if (!staysInView) {
          setTotalCount((prev) => (typeof prev === "number" ? Math.max(0, prev - 1) : prev));
        }
        setSuccessMsg(`Ishtirokchi (${userIdStr}) ma'lumotlari va kurs bo'limlari yangilandi.`);
        setEditingItem(null);
      } else {
        setEditError(data?.message || "Ma'lumotlarni saqlashda xatolik yuz berdi.");
      }
    } catch {
      setEditError("Server bilan bog'lanishda xatolik yuz berdi.");
    } finally {
      setSavingEdit(false);
    }
  };

  const handleToggleBlock = async (item: KursParticipant) => {
    const nextBlocked = !item.bloklangan;
    const actionLabel = nextBlocked ? "bloklashni" : "blokdan chiqarishni";
    const confirmed = window.confirm(
      `${item.ism || item.userId} (${item.userId}) foydalanuvchisini ${actionLabel} tasdiqlaysizmi?`
    );
    if (!confirmed) return;

    const userIdStr = String(item.userId);
    setActionUserId(userIdStr);
    setError(null);
    setSuccessMsg(null);

    try {
      const res = await fetch(`/api/kurs/ishtirokchilar/${encodeURIComponent(userIdStr)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ bloklangan: nextBlocked }),
      });

      if (res.status === 401) {
        router.push("/login");
        return;
      }

      const data = await res.json().catch(() => null);
      if (res.ok && data?.ok) {
        setParticipants((prev) =>
          prev.map((p) =>
            String(p.userId) === userIdStr ? { ...p, bloklangan: nextBlocked } : p
          )
        );
        setSuccessMsg(
          `Foydalanuvchi (${userIdStr}) ${nextBlocked ? "bloklandi" : "blokdan chiqarildi"}.`
        );
      } else {
        setError(data?.message || "Holatni o'zgartirishda xatolik yuz berdi.");
      }
    } catch {
      setError("Server bilan bog'lanishda xatolik yuz berdi.");
    } finally {
      setActionUserId(null);
    }
  };

  const handleDeleteParticipant = async (item: KursParticipant) => {
    const userIdStr = String(item.userId);
    const confirmed = window.confirm(
      `${item.ism || userIdStr} (${userIdStr}) foydalanuvchisini kurs ishtirokchilari ro'yxatidan o'chirishni tasdiqlaysizmi?`
    );
    if (!confirmed) return;

    setActionUserId(userIdStr);
    setError(null);
    setSuccessMsg(null);

    try {
      const res = await fetch(`/api/kurs/ishtirokchilar/${encodeURIComponent(userIdStr)}`, {
        method: "DELETE",
      });

      if (res.status === 401) {
        router.push("/login");
        return;
      }

      const data = await res.json().catch(() => null);
      if (res.ok && data?.ok) {
        setParticipants((prev) => prev.filter((p) => String(p.userId) !== userIdStr));
        setTotalCount((prev) => (typeof prev === "number" ? Math.max(0, prev - 1) : prev));
        setSuccessMsg(`Ishtirokchi (${userIdStr}) ro'yxatdan o'chirildi.`);
      } else {
        setError(data?.message || "Ishtirokchini o'chirishda xatolik yuz berdi.");
      }
    } catch {
      setError("Server bilan bog'lanishda xatolik yuz berdi.");
    } finally {
      setActionUserId(null);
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

  return (
    <div className="app-layout">
      <Sidebar isOpen={sidebarOpen} onClose={() => setSidebarOpen(false)} />

      <div className="main-content">
        <Header
          title="Kurs ishtirokchilari"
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

          {/* Qo'shish formasi */}
          <div className="content-card" style={{ marginBottom: "1.5rem" }}>
            <div className="card-header">
              <div>
                <h3 className="card-title">🎓 Qo&apos;shimcha ishtirokchi qo&apos;shish</h3>
                <p style={{ fontSize: "0.82rem", color: "var(--text-secondary)", marginTop: "4px" }}>
                  ℹ️ <b>Izoh:</b> Kurs guruhi a&apos;zolari o&apos;z bo&apos;limiga avtomatik ruxsat oladi; bu ro&apos;yxat qo&apos;shimcha ruxsat va natija monitoringi uchun.
                </p>
              </div>
              <Link href="/kurs-analitika" className="btn btn-outline" style={{ fontSize: "0.8rem" }}>
                📈 Kurs analitikasi & Passivlar
              </Link>
            </div>

            <form
              onSubmit={handleAddParticipant}
              style={{
                padding: "1.25rem",
                display: "flex",
                flexDirection: "column",
                gap: "1rem",
              }}
            >
              <div style={{ display: "flex", gap: "0.75rem", flexWrap: "wrap", alignItems: "flex-end" }}>
                <div style={{ flex: "1 1 200px" }}>
                  <label className="form-label" htmlFor="newUserId">
                    Telegram User ID *
                  </label>
                  <input
                    id="newUserId"
                    type="text"
                    className="form-input"
                    placeholder="Masalan: 123456789"
                    value={newUserId}
                    onChange={(e) => setNewUserId(e.target.value)}
                    required
                  />
                </div>

                <div style={{ flex: "1 1 220px" }}>
                  <label className="form-label" htmlFor="newIsm">
                    Ism / Izoh (ixtiyoriy)
                  </label>
                  <input
                    id="newIsm"
                    type="text"
                    className="form-input"
                    placeholder="Masalan: Alisher Karimov"
                    value={newIsm}
                    onChange={(e) => setNewIsm(e.target.value)}
                  />
                </div>

                {courseGroups.length > 0 && (
                  <div style={{ flex: "1 1 230px" }}>
                    <label className="form-label" htmlFor="newCohortSelect">
                      Oqim guruhi (ixtiyoriy cheklov)
                    </label>
                    <select
                      id="newCohortSelect"
                      className="form-input"
                      value={newCohortGroupId}
                      onChange={(e) => setNewCohortGroupId(e.target.value)}
                    >
                      <option value="">🔓 Cheklovsiz (barcha darslar ochiq)</option>
                      {courseGroups.map((g) => (
                        <option key={g.chatId} value={String(g.chatId)}>
                          {g.title} {g.cohortLabel ? `(${g.cohortLabel})` : ""}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={adding}
                  style={{ height: "40px" }}
                >
                  {adding ? "⏳ Qo'shilmoqda..." : "➕ Ro'yxatga qo'shish"}
                </button>
              </div>

              <div style={{ display: "flex", gap: "1rem", flexWrap: "wrap", alignItems: "center" }}>
                <span style={{ fontSize: "0.8rem", color: "var(--text-secondary)" }}>
                  Ruxsat beriladigan kurslar:
                </span>
                {KURS_TRACKS_UI.map((tr) => (
                  <label
                    key={tr.id}
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: "0.4rem",
                      cursor: "pointer",
                      fontSize: "0.82rem",
                      background: "var(--bg-primary)",
                      border: "1px solid var(--border-color)",
                      borderRadius: "var(--radius-sm)",
                      padding: "0.35rem 0.65rem",
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={newTracks.includes(tr.id)}
                      onChange={() => setNewTracks((prev) => toggleTrackInList(prev, tr.id))}
                    />
                    <span>
                      {tr.icon} {tr.shortTitle}
                    </span>
                  </label>
                ))}
              </div>
            </form>
          </div>

          {error && <div className="alert alert-danger" style={{ marginBottom: "1rem" }}>{error}</div>}
          {successMsg && <div className="alert alert-success" style={{ marginBottom: "1rem" }}>{successMsg}</div>}

          {/* Ro'yxat */}
          <div className="content-card">
            <div className="card-header">
              <div>
                <h3 className="card-title">
                  Kurs ishtirokchilari
                  {totalCount !== null ? ` (Jami: ${totalCount})` : ` (${participants.length}${hasMore ? "+" : ""})`}
                </h3>
                <p style={{ fontSize: "0.8rem", color: "var(--text-secondary)" }}>
                  Har bir o&apos;quvchining kurs bo&apos;limlari, shaxsiy va guruh natijalari profili
                </p>
              </div>

              <div className="search-box">
                <span className="search-icon">🔍</span>
                <input
                  type="text"
                  placeholder="ID yoki ism bo'yicha qidiruv..."
                  value={searchTerm}
                  onChange={handleSearchChange}
                  className="search-input"
                  style={{ minWidth: "250px" }}
                />
              </div>
            </div>

            <div className="filter-strip">
              <span style={{ fontSize: "0.8rem", color: "var(--text-secondary)" }}>Bo&apos;lim:</span>
              <button
                type="button"
                onClick={() => handleTrackFilterChange("")}
                className={`btn ${trackFilter === "" ? "btn-primary" : "btn-outline"}`}
                style={{ fontSize: "0.78rem", padding: "0.35rem 0.75rem" }}
              >
                Barchasi
              </button>
              {KURS_TRACKS_UI.map((tr) => (
                <button
                  key={tr.id}
                  type="button"
                  onClick={() => handleTrackFilterChange(tr.id)}
                  className={`btn ${trackFilter === tr.id ? "btn-primary" : "btn-outline"}`}
                  style={{ fontSize: "0.78rem", padding: "0.35rem 0.75rem" }}
                >
                  {tr.icon} {tr.shortTitle}
                </button>
              ))}
            </div>

            <div className="table-responsive">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Ism</th>
                    <th>Telegram ID</th>
                    <th>Kurs Bo&apos;limlari</th>
                    <th>Holati</th>
                    <th>Qo&apos;shilgan</th>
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
                  ) : participants.length === 0 ? (
                    <tr>
                      <td colSpan={6} style={{ textAlign: "center", padding: "2.5rem", color: "var(--text-muted)" }}>
                        {searchTerm || trackFilter
                          ? "Qidiruv yoki bo'lim filtri bo'yicha hech kim topilmadi."
                          : "Kurs ishtirokchilari ro'yxati hozircha bo'sh."}
                      </td>
                    </tr>
                  ) : (
                    participants.map((item) => {
                      const isBusy = actionUserId === String(item.userId);
                      const addedAt = item.qoshilgan || item.qoshilganVaqt;
                      const tracks =
                        Array.isArray(item.tracks) && item.tracks.length > 0
                          ? item.tracks
                          : (["k0_ch1"] as KursTrackId[]);
                      return (
                        <tr key={String(item.userId)}>
                          <td>
                            <div style={{ fontWeight: 600 }}>{item.ism || "Ismsiz"}</div>
                            {item.username && (
                              <div style={{ fontSize: "0.75rem", color: "var(--primary)" }}>
                                @{item.username.replace(/^@/, "")}
                              </div>
                            )}
                          </td>
                          <td>
                            <code>{item.userId}</code>
                          </td>
                          <td>
                            <div style={{ display: "flex", gap: "0.35rem", flexWrap: "wrap" }}>
                              {tracks.map((trId) => {
                                const meta = getTrackUiMeta(trId);
                                return (
                                  <span
                                    key={trId}
                                    className="badge badge-next"
                                    style={{ fontSize: "0.72rem" }}
                                  >
                                    {meta.icon} {meta.shortTitle}
                                  </span>
                                );
                              })}
                            </div>
                            {item.cohortGroupId && (
                              <div style={{ fontSize: "0.72rem", color: "var(--text-secondary)", marginTop: "3px" }}>
                                🏷 Oqim:{" "}
                                {courseGroups.find((g) => g.chatId === item.cohortGroupId)?.cohortLabel ||
                                  courseGroups.find((g) => g.chatId === item.cohortGroupId)?.title ||
                                  item.cohortGroupId}
                              </div>
                            )}
                          </td>
                          <td>
                            {item.bloklangan ? (
                              <span className="badge badge-danger">🚫 Bloklangan</span>
                            ) : (
                              <span className="badge badge-success">✅ Faol</span>
                            )}
                          </td>
                          <td style={{ fontSize: "0.8rem", color: "var(--text-secondary)" }}>
                            {formatDate(addedAt)}
                          </td>
                          <td>
                            <div style={{ display: "flex", gap: "0.45rem", flexWrap: "wrap" }}>
                              <Link
                                href={`/kurs-ishtirokchilari/${encodeURIComponent(String(item.userId))}`}
                                className="btn btn-primary"
                                style={{ fontSize: "0.75rem", padding: "0.3rem 0.65rem" }}
                              >
                                📊 Natijalar
                              </Link>
                              <button
                                type="button"
                                onClick={() => openEditModal(item)}
                                disabled={isBusy}
                                className="btn btn-outline"
                                style={{ fontSize: "0.75rem", padding: "0.3rem 0.65rem" }}
                              >
                                ✏️ Bo&apos;limlar
                              </button>
                              <button
                                type="button"
                                onClick={() => handleToggleBlock(item)}
                                disabled={isBusy}
                                className="btn btn-outline"
                                style={{ fontSize: "0.75rem", padding: "0.3rem 0.65rem" }}
                              >
                                {item.bloklangan ? "🔓 Ochish" : "🚫 Bloklash"}
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDeleteParticipant(item)}
                                disabled={isBusy}
                                className="btn btn-danger-outline"
                                style={{ fontSize: "0.75rem", padding: "0.3rem 0.65rem" }}
                              >
                                🗑️
                              </button>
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
                  onClick={() => nextCursor && fetchParticipants(searchTerm, trackFilter, nextCursor)}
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

      {/* Bo'limlar va ismni tahrirlash modali */}
      {editingItem && (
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
              maxWidth: "480px",
              width: "100%",
              padding: "1.25rem 1.5rem",
            }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "1rem" }}>
              <h3 style={{ fontSize: "1.05rem", fontWeight: 700 }}>
                ✏️ Ishtirokchini tahrirlash ({editingItem.userId})
              </h3>
              <button
                type="button"
                onClick={() => setEditingItem(null)}
                style={{ background: "none", border: "none", color: "var(--text-secondary)", fontSize: "1.2rem", cursor: "pointer" }}
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleSaveEdit} style={{ display: "flex", flexDirection: "column", gap: "1rem" }}>
              {editError && (
                <div className="alert alert-danger" style={{ marginBottom: 0 }}>
                  {editError}
                </div>
              )}

              <div>
                <label className="form-label" htmlFor="editIsmInput">
                  Ism / Izoh
                </label>
                <input
                  id="editIsmInput"
                  type="text"
                  className="form-input"
                  value={editIsm}
                  onChange={(e) => setEditIsm(e.target.value)}
                />
              </div>

              <div>
                <span className="form-label">Ruxsat etilgan kurs bo&apos;limlari:</span>
                <div style={{ display: "flex", flexDirection: "column", gap: "0.5rem", marginTop: "0.25rem" }}>
                  {KURS_TRACKS_UI.map((tr) => (
                    <label
                      key={tr.id}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: "0.5rem",
                        padding: "0.5rem 0.75rem",
                        background: "var(--bg-primary)",
                        border: "1px solid var(--border-color)",
                        borderRadius: "var(--radius-sm)",
                        cursor: "pointer",
                        fontSize: "0.85rem",
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={editTracks.includes(tr.id)}
                        onChange={() => setEditTracks((prev) => toggleTrackInList(prev, tr.id))}
                      />
                      <span>
                        {tr.icon} {tr.title}
                      </span>
                    </label>
                  ))}
                </div>
              </div>

              {(courseGroups.length > 0 || Boolean(editCohortGroupId)) && (
                <div>
                  <label className="form-label" htmlFor="editCohortSelect">
                    Oqim guruhiga bog&apos;lash (ochiq darslar cheklovi)
                  </label>
                  <select
                    id="editCohortSelect"
                    className="form-input"
                    value={editCohortGroupId}
                    onChange={(e) => setEditCohortGroupId(e.target.value)}
                  >
                    <option value="">🔓 Cheklovsiz (barcha darslar ochiq)</option>
                    {editCohortGroupId &&
                      !courseGroups.some((g) => String(g.chatId) === editCohortGroupId) && (
                        <option value={editCohortGroupId}>
                          Biriktirilgan guruh ({editCohortGroupId})
                        </option>
                      )}
                    {courseGroups.map((g) => (
                      <option key={g.chatId} value={String(g.chatId)}>
                        {g.title} {g.cohortLabel ? `(${g.cohortLabel})` : ""}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div style={{ display: "flex", justifyContent: "flex-end", gap: "0.75rem" }}>
                <button type="button" onClick={() => setEditingItem(null)} className="btn btn-outline">
                  Bekor qilish
                </button>
                <button type="submit" className="btn btn-primary" disabled={savingEdit}>
                  {savingEdit ? "⏳ Saqlanmoqda..." : "💾 Saqlash"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
