"use client";

import { useEffect, useState, useRef } from "react";
import { useRouter } from "next/navigation";
import Sidebar from "@/components/Sidebar";
import Header from "@/components/Header";
import SessionWarmupBanner from "@/components/SessionWarmupBanner";
import { useToast } from "@/components/ToastProvider";
import { IconSend, IconX } from "@/components/Icons";
import { useAdminSession } from "@/lib/useAdminSession";

interface BotUserItem {
  userId: number | string;
  firstName: string;
  lastName: string | null;
  username: string | null;
  privateChatActive: boolean;
  publicPrivateAccess?: boolean;
  publicPrivateExpiresAt?: string | null;
  publicPrivateGrantedAt?: string | null;
  publicPrivateGrantedBy?: string | null;
  lastActivity: string;
  updatedAt: string;
}

type DurationChoice = "forever" | "7" | "30" | "90";

function isVipActive(u: BotUserItem): { active: boolean; expired: boolean } {
  if (!u.publicPrivateAccess) {
    return { active: false, expired: false };
  }
  if (!u.publicPrivateExpiresAt) {
    return { active: true, expired: false };
  }
  const expMs = Date.parse(u.publicPrivateExpiresAt);
  if (!Number.isFinite(expMs) || expMs <= Date.now()) {
    return { active: false, expired: true };
  }
  return { active: true, expired: false };
}

function durationChoiceToDays(choice: DurationChoice): number | null {
  if (choice === "forever") return null;
  return Number(choice);
}

export default function UsersPage() {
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
  const [users, setUsers] = useState<BotUserItem[]>([]);
  const [totalCount, setTotalCount] = useState<number | null>(null);
  const [vipCount, setVipCount] = useState<number | null>(null);
  const [vipOnly, setVipOnly] = useState(false);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [searchTerm, setSearchTerm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [savingUserId, setSavingUserId] = useState<string | null>(null);

  // Quick grant by Telegram User ID form
  const [quickUserId, setQuickUserId] = useState("");
  const [quickFirstName, setQuickFirstName] = useState("");
  const [quickDuration, setQuickDuration] = useState<DurationChoice>("forever");
  const [quickSubmitting, setQuickSubmitting] = useState(false);

  // Modal for granting/updating VIP duration on an existing row
  const [grantModalUser, setGrantModalUser] = useState<BotUserItem | null>(null);
  const [grantModalDuration, setGrantModalDuration] = useState<DurationChoice>("forever");

  // Slide-over Quick Profile Drawer + Direct Message (DM)
  const [drawerUser, setDrawerUser] = useState<BotUserItem | null>(null);
  const [drawerResults, setDrawerResults] = useState<any[]>([]);
  const [drawerLoadingResults, setDrawerLoadingResults] = useState(false);
  const [dmText, setDmText] = useState("");
  const [dmSending, setDmSending] = useState(false);

  const openUserDrawer = async (u: BotUserItem) => {
    setDrawerUser(u);
    setDmText("");
    setDrawerResults([]);
    setDrawerLoadingResults(true);
    try {
      const res = await fetch(
        `/api/results?userId=${encodeURIComponent(String(u.userId))}&limit=6`,
        { cache: "no-store" }
      );
      if (res.ok) {
        const data = await res.json().catch(() => null);
        if (data?.ok && Array.isArray(data.sessions)) {
          setDrawerResults(data.sessions);
        }
      }
    } catch {
      // ignore
    } finally {
      setDrawerLoadingResults(false);
    }
  };

  const handleSendDirectMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!drawerUser || !dmText.trim()) return;
    setDmSending(true);
    try {
      const res = await fetch(
        `/api/users/${encodeURIComponent(String(drawerUser.userId))}/message`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ message: dmText.trim() }),
        }
      );
      const data = await res.json().catch(() => null);
      if (res.ok && data?.ok) {
        toast.success(`Xabar ${drawerUser.firstName || drawerUser.userId} ga muvaffaqiyatli yuborildi!`);
        setDmText("");
      } else {
        toast.error(data?.message || "Xabar yuborib bo‘lmadi.");
      }
    } catch {
      toast.error("Server bilan bog‘lanishda xatolik yuz berdi.");
    } finally {
      setDmSending(false);
    }
  };

  const abortControllerRef = useRef<AbortController | null>(null);
  const searchSeqRef = useRef<number>(0);
  const isInitialMount = useRef<boolean>(true);

  const fetchUsers = async (query: string, onlyVip: boolean, cursor?: string | null) => {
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
      if (onlyVip) params.set("vipOnly", "true");
      if (cursor) params.set("cursor", cursor);
      const queryString = params.toString();
      const url = queryString ? `/api/users?${queryString}` : "/api/users";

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
          setUsers((prev) => [...prev, ...(data.users || [])]);
        } else {
          setUsers(data.users || []);
        }
        setTotalCount(typeof data.total === "number" ? data.total : null);
        if (typeof data.vipCount === "number") {
          setVipCount(data.vipCount);
        }
        setNextCursor(data.nextCursor || null);
        setHasMore(Boolean(data.hasMore));
        setError(null);
      } else {
        setError(data?.message || "Foydalanuvchilar ro'yxatini yuklashda xatolik yuz berdi.");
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

  // Close grant modal on Escape
  useEffect(() => {
    if (!grantModalUser) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !savingUserId) {
        setGrantModalUser(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [grantModalUser, savingUserId]);

  // Debounced search & filter refresh
  useEffect(() => {
    if (!isReady) return;

    if (isInitialMount.current) {
      isInitialMount.current = false;
      fetchUsers(searchTerm, vipOnly, null);
      return;
    }

    const timer = setTimeout(() => {
      setUsers([]);
      setNextCursor(null);
      setHasMore(false);
      fetchUsers(searchTerm, vipOnly, null);
    }, 250);

    return () => clearTimeout(timer);
  }, [isReady, searchTerm, vipOnly]);

  const handleSearchChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    abortControllerRef.current?.abort();
    searchSeqRef.current++;
    setUsers([]);
    setNextCursor(null);
    setHasMore(false);
    setTotalCount(null);
    setLoadingMore(false);
    setLoading(true);
    setSearchTerm(e.target.value);
  };

  const handleLoadMore = () => {
    if (nextCursor && !loadingMore) {
      fetchUsers(searchTerm, vipOnly, nextCursor);
    }
  };

  const applyPublicAccessChange = async (
    targetUserId: string | number,
    payload: { enabled: boolean; durationDays?: number | null; firstName?: string }
  ) => {
    const idStr = String(targetUserId).trim();
    setSavingUserId(idStr);
    setError(null);
    setNotice(null);

    try {
      const res = await fetch(`/api/users/${encodeURIComponent(idStr)}/public-access`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (res.status === 401) {
        router.push("/login");
        return false;
      }
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.ok) {
        setError(data?.message || "Maxsus ruxsatni yangilashda xatolik yuz berdi.");
        return false;
      }

      setNotice(
        payload.enabled
          ? `✅ ID ${idStr} uchun barcha ommaviy testlarga shaxsiy ruxsat berildi.`
          : `🔒 ID ${idStr} uchun maxsus shaxsiy ruxsat bekor qilindi.`
      );
      await fetchUsers(searchTerm, vipOnly, null);
      return true;
    } catch {
      setError("Server bilan bog'lanishda xatolik yuz berdi.");
      return false;
    } finally {
      setSavingUserId(null);
    }
  };

  const handleQuickGrantSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const numericId = Number(quickUserId.trim());
    if (!Number.isInteger(numericId) || numericId <= 0) {
      setError("Telegram User ID musbat butun son bo'lishi kerak (masalan: 123456789).");
      return;
    }

    setQuickSubmitting(true);
    const ok = await applyPublicAccessChange(numericId, {
      enabled: true,
      durationDays: durationChoiceToDays(quickDuration),
      firstName: quickFirstName.trim() || undefined,
    });
    setQuickSubmitting(false);

    if (ok) {
      setQuickUserId("");
      setQuickFirstName("");
      setQuickDuration("forever");
    }
  };

  const formatDate = (isoString?: string | null) => {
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

  const formatShortDate = (isoString?: string | null) => {
    if (!isoString) return "—";
    try {
      const d = new Date(isoString);
      return d.toLocaleDateString("uz-UZ", {
        year: "numeric",
        month: "short",
        day: "numeric",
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
          title="Foydalanuvchilar ro'yxati"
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

          {/* Quick grant by Telegram ID */}
          <div className="content-card" style={{ marginBottom: "1rem", padding: "1rem 1.25rem" }}>
            <div style={{ marginBottom: "0.75rem" }}>
              <h3 className="card-title" style={{ marginBottom: "0.2rem" }}>
                🌟 Maxsus shaxsiy ruxsat (Ommaviy testlar uchun)
              </h3>
              <p style={{ fontSize: "0.82rem", color: "var(--text-secondary)", margin: 0 }}>
                Tanlangan foydalanuvchiga botning shaxsiy chatida barcha ommaviy fan/bo‘lim testlarini
                yechish huquqini beradi. Yopiq kurs darslari alohida himoyalanganligicha qoladi.
              </p>
            </div>

            <form
              onSubmit={handleQuickGrantSubmit}
              style={{
                display: "flex",
                flexWrap: "wrap",
                gap: "0.6rem",
                alignItems: "center",
              }}
            >
              <input
                type="text"
                inputMode="numeric"
                placeholder="Telegram User ID (masalan: 123456789)"
                value={quickUserId}
                onChange={(e) => setQuickUserId(e.target.value)}
                className="search-input"
                style={{ minWidth: "240px", paddingLeft: "0.75rem" }}
                disabled={quickSubmitting}
              />
              <input
                type="text"
                placeholder="Ism (ixtiyoriy)"
                value={quickFirstName}
                onChange={(e) => setQuickFirstName(e.target.value)}
                className="search-input"
                style={{ minWidth: "170px", paddingLeft: "0.75rem" }}
                disabled={quickSubmitting}
              />
              <select
                value={quickDuration}
                onChange={(e) => setQuickDuration(e.target.value as DurationChoice)}
                className="search-input"
                style={{ minWidth: "160px", paddingLeft: "0.75rem" }}
                disabled={quickSubmitting}
              >
                <option value="forever">♾ Cheksiz (doimiy)</option>
                <option value="7">⏳ 7 kun</option>
                <option value="30">⏳ 30 kun</option>
                <option value="90">⏳ 90 kun</option>
              </select>
              <button
                type="submit"
                className="btn btn-primary"
                disabled={quickSubmitting || !quickUserId.trim()}
              >
                {quickSubmitting ? "⏳ Saqlanmoqda..." : "🔓 ID orqali ruxsat berish"}
              </button>
            </form>
          </div>

          <div className="content-card">
            <div className="card-header" style={{ flexWrap: "wrap", gap: "0.75rem" }}>
              <div>
                <h3 className="card-title">
                  {vipOnly
                    ? "🌟 Maxsus shaxsiy ruxsatli foydalanuvchilar"
                    : searchTerm
                    ? "Qidiruv natijalari"
                    : "Ma'lum Foydalanuvchilar"}
                  {totalCount !== null ? ` (Jami: ${totalCount})` : ` (${users.length}${hasMore ? "+" : ""})`}
                </h3>
                <div style={{ display: "flex", gap: "0.5rem", marginTop: "0.5rem", flexWrap: "wrap" }}>
                  <button
                    type="button"
                    onClick={() => setVipOnly(false)}
                    className={`btn ${!vipOnly ? "btn-primary" : "btn-outline"}`}
                    style={{ padding: "0.3rem 0.7rem", fontSize: "0.8rem" }}
                  >
                    Barcha foydalanuvchilar
                  </button>
                  <button
                    type="button"
                    onClick={() => setVipOnly(true)}
                    className={`btn ${vipOnly ? "btn-primary" : "btn-outline"}`}
                    style={{ padding: "0.3rem 0.7rem", fontSize: "0.8rem" }}
                  >
                    🌟 Maxsus shaxsiy ruxsat{vipCount !== null ? ` (${vipCount})` : ""}
                  </button>
                </div>
              </div>

              <div className="search-box">
                <span className="search-icon">🔍</span>
                <input
                  type="text"
                  placeholder="Aniq ID yoki username/ism boshi bo'yicha qidiruv..."
                  value={searchTerm}
                  onChange={handleSearchChange}
                  className="search-input"
                  style={{ minWidth: "300px" }}
                />
              </div>
            </div>

            {notice && (
              <div className="alert alert-success" style={{ margin: "0.75rem 1rem 0" }}>
                {notice}
              </div>
            )}

            {error && <div className="alert alert-danger" style={{ margin: "1rem" }}>{error}</div>}

            <div className="table-responsive">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Foydalanuvchi</th>
                    <th>Telegram ID</th>
                    <th>Username</th>
                    <th>Shaxsiy Chat</th>
                    <th>Maxsus ruxsat (Ommaviy)</th>
                    <th>Oxirgi Faollik</th>
                  </tr>
                </thead>
                <tbody>
                  {loading ? (
                    <tr>
                      <td colSpan={6} style={{ textAlign: "center", padding: "2rem" }}>
                        ⏳ Yuklanmoqda...
                      </td>
                    </tr>
                  ) : users.length === 0 ? (
                    <tr>
                      <td colSpan={6} style={{ textAlign: "center", padding: "2rem", color: "var(--text-muted)" }}>
                        {vipOnly
                          ? "Hozircha maxsus shaxsiy ruxsat berilgan foydalanuvchilar yo'q."
                          : searchTerm
                          ? "Qidiruv bo'yicha hech kim topilmadi."
                          : "Hozircha foydalanuvchilar mavjud emas."}
                      </td>
                    </tr>
                  ) : (
                    users.map((u) => {
                      const vip = isVipActive(u);
                      const rowId = String(u.userId);
                      const busy = savingUserId === rowId;

                      return (
                        <tr key={rowId}>
                          <td style={{ fontWeight: 600 }}>
                            <button
                              type="button"
                              onClick={() => void openUserDrawer(u)}
                              style={{
                                background: "none",
                                border: "none",
                                padding: 0,
                                fontWeight: 700,
                                color: "var(--primary)",
                                cursor: "pointer",
                                textAlign: "left",
                              }}
                            >
                              {u.firstName} {u.lastName || ""}
                            </button>
                          </td>
                          <td>
                            <code>{u.userId}</code>
                          </td>
                          <td>
                            {u.username ? (
                              <a
                                href={`https://t.me/${u.username}`}
                                target="_blank"
                                rel="noreferrer"
                                style={{ color: "var(--primary)", fontWeight: 500 }}
                              >
                                @{u.username}
                              </a>
                            ) : (
                              <span style={{ color: "var(--text-muted)" }}>—</span>
                            )}
                          </td>
                          <td>
                            {u.privateChatActive ? (
                              <span className="badge badge-success">Faol (Start)</span>
                            ) : (
                              <span className="badge badge-warning">Quiz qatnashchisi</span>
                            )}
                          </td>
                          <td>
                            <div style={{ display: "flex", alignItems: "center", gap: "0.4rem", flexWrap: "wrap" }}>
                              {vip.active ? (
                                <>
                                  <span className="badge badge-success">
                                    {u.publicPrivateExpiresAt
                                      ? `${formatShortDate(u.publicPrivateExpiresAt)} gacha`
                                      : "Faol (Cheksiz)"}
                                  </span>
                                  <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() => applyPublicAccessChange(rowId, { enabled: false })}
                                    className="btn btn-danger-outline"
                                    style={{ padding: "0.22rem 0.52rem", fontSize: "0.75rem" }}
                                  >
                                    {busy ? "..." : "Bekor qilish"}
                                  </button>
                                  <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() => {
                                      setGrantModalUser(u);
                                      setGrantModalDuration("30");
                                    }}
                                    className="btn btn-outline"
                                    style={{ padding: "0.22rem 0.52rem", fontSize: "0.75rem" }}
                                  >
                                    Muddat
                                  </button>
                                </>
                              ) : (
                                <>
                                  {vip.expired && (
                                    <span className="badge badge-warning">Muddati tugagan</span>
                                  )}
                                  <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() => {
                                      setGrantModalUser(u);
                                      setGrantModalDuration("forever");
                                    }}
                                    className="btn btn-emerald"
                                    style={{ padding: "0.24rem 0.6rem", fontSize: "0.76rem" }}
                                  >
                                    {busy ? "..." : "Ruxsat berish"}
                                  </button>
                                </>
                              )}
                              <button
                                type="button"
                                onClick={() => void openUserDrawer(u)}
                                className="btn btn-outline"
                                style={{ padding: "0.24rem 0.55rem", fontSize: "0.75rem" }}
                                title="Profil va shaxsiy xabar yuborish"
                              >
                                <IconSend size={12} /> Xabar
                              </button>
                            </div>
                          </td>
                          <td style={{ color: "var(--text-secondary)", fontSize: "0.8rem" }}>
                            {formatDate(u.lastActivity)}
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

      {/* Modal for choosing duration when granting/extending VIP access */}
      {grantModalUser && (
        <div
          onClick={() => {
            if (!savingUserId) setGrantModalUser(null);
          }}
          style={{
            position: "fixed",
            inset: 0,
            background: "rgba(0, 0, 0, 0.6)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            zIndex: 1000,
            padding: "1rem",
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="content-card"
            style={{ width: "100%", maxWidth: "430px", padding: "1.25rem" }}
          >
            <h3 className="card-title" style={{ marginBottom: "0.5rem" }}>
              🌟 Shaxsiy ruxsat muddati
            </h3>
            <p style={{ fontSize: "0.85rem", color: "var(--text-secondary)", marginBottom: "0.9rem" }}>
              <b>
                {grantModalUser.firstName} {grantModalUser.lastName || ""}
              </b>{" "}
              (<code>{grantModalUser.userId}</code>) uchun barcha ommaviy testlarni shaxsiy chatda yechish muddatini tanlang:
            </p>

            <select
              value={grantModalDuration}
              onChange={(e) => setGrantModalDuration(e.target.value as DurationChoice)}
              className="search-input"
              style={{ width: "100%", paddingLeft: "0.75rem", marginBottom: "1rem" }}
              disabled={Boolean(savingUserId)}
            >
              <option value="forever">♾ Cheksiz (doimiy ruxsat)</option>
              <option value="7">⏳ 7 kunlik ruxsat</option>
              <option value="30">⏳ 30 kunlik ruxsat</option>
              <option value="90">⏳ 90 kunlik ruxsat</option>
            </select>

            <div style={{ display: "flex", justifyContent: "flex-end", gap: "0.5rem" }}>
              <button
                type="button"
                className="btn btn-outline"
                disabled={Boolean(savingUserId)}
                onClick={() => setGrantModalUser(null)}
              >
                Bekor qilish
              </button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={Boolean(savingUserId)}
                onClick={async () => {
                  const ok = await applyPublicAccessChange(grantModalUser.userId, {
                    enabled: true,
                    durationDays: durationChoiceToDays(grantModalDuration),
                    firstName: grantModalUser.firstName || undefined,
                  });
                  if (ok) setGrantModalUser(null);
                }}
              >
                {savingUserId ? "⏳ Saqlanmoqda..." : "✅ Tasdiqlash"}
              </button>
            </div>
          </div>
        </div>
      )}
      {/* Slide-over User Quick Profile & Direct Message Drawer */}
      {drawerUser && (
        <div className="drawer-backdrop" onClick={() => setDrawerUser(null)}>
          <div className="drawer-panel" onClick={(e) => e.stopPropagation()}>
            <div className="drawer-header">
              <div>
                <h3 style={{ fontSize: "1.05rem", fontWeight: 700 }}>
                  {drawerUser.firstName} {drawerUser.lastName || ""}
                </h3>
                <div style={{ fontSize: "0.78rem", color: "var(--text-muted)", marginTop: "2px" }}>
                  {drawerUser.username ? `@${drawerUser.username} · ` : ""}
                  <code>{drawerUser.userId}</code>
                </div>
              </div>
              <button
                type="button"
                className="btn btn-outline"
                style={{ padding: "0.35rem" }}
                onClick={() => setDrawerUser(null)}
                aria-label="Yopish"
              >
                <IconX size={16} />
              </button>
            </div>

            <div className="drawer-body">
              {/* Status summary */}
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "1fr 1fr",
                  gap: "0.65rem",
                }}
              >
                <div style={{ padding: "0.75rem", borderRadius: "10px", background: "var(--bg-card)", border: "1px solid var(--border-color)" }}>
                  <div style={{ fontSize: "0.72rem", color: "var(--text-muted)" }}>Shaxsiy chat</div>
                  <div style={{ fontWeight: 700, fontSize: "0.86rem", marginTop: "3px" }}>
                    {drawerUser.privateChatActive ? "Faol (/start)" : "Nofaol"}
                  </div>
                </div>
                <div style={{ padding: "0.75rem", borderRadius: "10px", background: "var(--bg-card)", border: "1px solid var(--border-color)" }}>
                  <div style={{ fontSize: "0.72rem", color: "var(--text-muted)" }}>Ommaviy VIP ruxsat</div>
                  <div style={{ fontWeight: 700, fontSize: "0.86rem", marginTop: "3px" }}>
                    {isVipActive(drawerUser).active
                      ? drawerUser.publicPrivateExpiresAt
                        ? `${formatShortDate(drawerUser.publicPrivateExpiresAt)} gacha`
                        : "Doimiy faol"
                      : "Berilmagan"}
                  </div>
                </div>
              </div>

              {/* Direct Message form */}
              <form
                onSubmit={handleSendDirectMessage}
                style={{
                  padding: "1rem",
                  borderRadius: "12px",
                  background: "var(--bg-card)",
                  border: "1px solid var(--border-color)",
                  display: "flex",
                  flexDirection: "column",
                  gap: "0.65rem",
                }}
              >
                <label className="form-label" style={{ marginBottom: 0 }}>
                  Bot nomidan shaxsiy xabar (DM) yuborish
                </label>
                <textarea
                  rows={4}
                  className="form-input"
                  placeholder="Masalan: Assalomu alaykum! 5-dars testini yakunlashni unutmang — /menu orqali davom etishingiz mumkin."
                  value={dmText}
                  onChange={(e) => setDmText(e.target.value)}
                  disabled={dmSending}
                />
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={dmSending || !dmText.trim()}
                >
                  <IconSend size={14} />
                  {dmSending ? "Yuborilmoqda..." : "Shaxsiy xabar yuborish"}
                </button>
              </form>

              {/* Recent quiz activity */}
              <div>
                <div style={{ fontSize: "0.82rem", fontWeight: 700, marginBottom: "0.55rem" }}>
                  Oxirgi test natijalari
                </div>
                {drawerLoadingResults ? (
                  <div style={{ fontSize: "0.82rem", color: "var(--text-muted)" }}>Yuklanmoqda...</div>
                ) : drawerResults.length === 0 ? (
                  <div style={{ fontSize: "0.82rem", color: "var(--text-muted)" }}>
                    Yaqin orada yakunlangan test natijalari topilmadi.
                  </div>
                ) : (
                  <div style={{ display: "flex", flexDirection: "column", gap: "0.5rem" }}>
                    {drawerResults.map((s: any) => (
                      <div
                        key={s.sessionId}
                        style={{
                          padding: "0.65rem 0.8rem",
                          borderRadius: "9px",
                          border: "1px solid var(--border-color)",
                          display: "flex",
                          justifyContent: "space-between",
                          alignItems: "center",
                          gap: "0.5rem",
                          fontSize: "0.8rem",
                        }}
                      >
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                            {s.quizTitle || s.quizId}
                          </div>
                          <div style={{ fontSize: "0.72rem", color: "var(--text-muted)" }}>
                            {formatDate(s.createdAt)}
                          </div>
                        </div>
                        <span className="badge badge-next">{s.quizId}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
