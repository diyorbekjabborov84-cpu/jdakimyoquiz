"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Sidebar from "@/components/Sidebar";
import Header from "@/components/Header";
import SessionWarmupBanner from "@/components/SessionWarmupBanner";
import { useAdminSession } from "@/lib/useAdminSession";
import { KURS_TRACKS_UI, KursTrackId } from "@/lib/kursMeta";

interface AuditLogItem {
  id?: string;
  admin: string;
  action: string;
  details?: Record<string, any>;
  ip?: string;
  timestamp: string;
}

interface TrackSettingState {
  enabled: boolean;
  questionTimeSeconds: number;
  passThresholdPercent: number;
}

type TrackSettingsMap = Record<KursTrackId, TrackSettingState>;
type TrackDraftMap = Record<KursTrackId, { questionTimeSeconds: string; passThresholdPercent: string }>;

interface BotSettings {
  adminContact: string;
  defaultGroupMode: "asosiy" | "ochiq_emas";
  kursQuestionTimeSeconds: number;
  tracks?: TrackSettingsMap;
  defaultQuestionTimeSeconds: number;
  botUsername: string;
  adminGoogleEmail: string;
  adminTelegramId: string | null;
  environment: string;
}

const DEFAULT_TRACKS: TrackSettingsMap = {
  k0_ch1: { enabled: true, questionTimeSeconds: 25, passThresholdPercent: 75 },
  k0_ch2: { enabled: true, questionTimeSeconds: 25, passThresholdPercent: 75 },
  org_0: { enabled: true, questionTimeSeconds: 25, passThresholdPercent: 75 },
};

function toTrackDrafts(t: TrackSettingsMap): TrackDraftMap {
  return {
    k0_ch1: {
      questionTimeSeconds: String(t.k0_ch1.questionTimeSeconds),
      passThresholdPercent: String(t.k0_ch1.passThresholdPercent),
    },
    k0_ch2: {
      questionTimeSeconds: String(t.k0_ch2.questionTimeSeconds),
      passThresholdPercent: String(t.k0_ch2.passThresholdPercent),
    },
    org_0: {
      questionTimeSeconds: String(t.org_0.questionTimeSeconds),
      passThresholdPercent: String(t.org_0.passThresholdPercent),
    },
  };
}

export default function SettingsPage() {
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

  const [settings, setSettings] = useState<BotSettings | null>(null);
  const [adminContactInput, setAdminContactInput] = useState("@diyorbek_jabborov");
  const [defaultGroupModeInput, setDefaultGroupModeInput] = useState<"asosiy" | "ochiq_emas">("asosiy");
  const [kursQuestionTimeInput, setKursQuestionTimeInput] = useState<number>(25);
  const [tracksInput, setTracksInput] = useState<TrackSettingsMap>(DEFAULT_TRACKS);
  const [trackDrafts, setTrackDrafts] = useState<TrackDraftMap>(() => toTrackDrafts(DEFAULT_TRACKS));
  const [saving, setSaving] = useState(false);

  const [auditLogs, setAuditLogs] = useState<AuditLogItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!isReady) return;
    void fetchSettingsAndLogs();
  }, [isReady]);

  const fetchSettingsAndLogs = async () => {
    setLoading(true);
    setError(null);
    try {
      const [settingsRes, logsRes] = await Promise.all([
        fetch("/api/settings", { signal: AbortSignal.timeout(10000) }),
        fetch("/api/audit-logs", { signal: AbortSignal.timeout(10000) }),
      ]);

      if (settingsRes.status === 401 || logsRes.status === 401) {
        router.push("/login");
        return;
      }

      const [settingsData, logsData] = await Promise.all([
        settingsRes.json().catch(() => null),
        logsRes.json().catch(() => null),
      ]);

      if (settingsRes.ok && settingsData?.ok && settingsData.settings) {
        const s: BotSettings = settingsData.settings;
        setSettings(s);
        setAdminContactInput(s.adminContact || "@diyorbek_jabborov");
        setDefaultGroupModeInput(
          s.defaultGroupMode === "ochiq_emas" ? "ochiq_emas" : "asosiy"
        );
        const timeSec = Number(s.kursQuestionTimeSeconds);
        setKursQuestionTimeInput(
          Number.isInteger(timeSec) && timeSec >= 20 && timeSec <= 25 ? timeSec : 25
        );
        if (s.tracks) {
          const nextTracks: TrackSettingsMap = {
            k0_ch1: {
              enabled: s.tracks.k0_ch1?.enabled ?? true,
              questionTimeSeconds: s.tracks.k0_ch1?.questionTimeSeconds ?? 25,
              passThresholdPercent: s.tracks.k0_ch1?.passThresholdPercent ?? 75,
            },
            k0_ch2: {
              enabled: s.tracks.k0_ch2?.enabled ?? true,
              questionTimeSeconds: s.tracks.k0_ch2?.questionTimeSeconds ?? 25,
              passThresholdPercent: s.tracks.k0_ch2?.passThresholdPercent ?? 75,
            },
            org_0: {
              enabled: s.tracks.org_0?.enabled ?? true,
              questionTimeSeconds: s.tracks.org_0?.questionTimeSeconds ?? 25,
              passThresholdPercent: s.tracks.org_0?.passThresholdPercent ?? 75,
            },
          };
          setTracksInput(nextTracks);
          setTrackDrafts(toTrackDrafts(nextTracks));
        }
      } else if (!settingsRes.ok) {
        setError(settingsData?.message || "Sozlamalarni yuklashda xatolik yuz berdi.");
      }
      if (logsRes.ok && logsData?.ok) {
        setAuditLogs(logsData.logs || []);
      }
    } catch {
      setError("Sozlamalar va audit loglarini yuklashda xatolik yuz berdi.");
    } finally {
      setLoading(false);
    }
  };

  const updateTrackField = <K extends keyof TrackSettingState>(
    trackId: KursTrackId,
    field: K,
    val: TrackSettingState[K]
  ) => {
    setTracksInput((prev) => ({
      ...prev,
      [trackId]: {
        ...prev[trackId],
        [field]: val,
      },
    }));
  };

  const updateTrackDraft = (
    trackId: KursTrackId,
    field: "questionTimeSeconds" | "passThresholdPercent",
    raw: string
  ) => {
    setTrackDrafts((prev) => ({
      ...prev,
      [trackId]: {
        ...prev[trackId],
        [field]: raw,
      },
    }));
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedContact = adminContactInput.trim();
    if (!trimmedContact) {
      setError("Admin aloqa ma'lumoti bo'sh bo'lishi mumkin emas.");
      return;
    }

    const validatedTracks: TrackSettingsMap = {
      k0_ch1: { ...tracksInput.k0_ch1 },
      k0_ch2: { ...tracksInput.k0_ch2 },
      org_0: { ...tracksInput.org_0 },
    };

    for (const meta of KURS_TRACKS_UI) {
      const draft = trackDrafts[meta.id];
      const qt = Number(draft.questionTimeSeconds.trim());
      if (draft.questionTimeSeconds.trim() === "" || !Number.isInteger(qt) || qt < 15 || qt > 60) {
        setError(`${meta.shortTitle}: savol vaqti 15 dan 60 soniyagacha butun son bo'lishi kerak.`);
        return;
      }
      const pt = Number(draft.passThresholdPercent.trim());
      if (draft.passThresholdPercent.trim() === "" || !Number.isInteger(pt) || pt < 50 || pt > 100) {
        setError(`${meta.shortTitle}: o'tish chegarasi 50% dan 100% gacha butun son bo'lishi kerak.`);
        return;
      }
      validatedTracks[meta.id] = {
        enabled: tracksInput[meta.id].enabled,
        questionTimeSeconds: qt,
        passThresholdPercent: pt,
      };
    }

    setTracksInput(validatedTracks);
    setSaving(true);
    setError(null);
    setSuccessMsg(null);

    try {
      const res = await fetch("/api/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          adminContact: trimmedContact,
          defaultGroupMode: defaultGroupModeInput,
          kursQuestionTimeSeconds: Number(kursQuestionTimeInput),
          tracks: validatedTracks,
        }),
      });

      if (res.status === 401) {
        router.push("/login");
        return;
      }

      const data = await res.json().catch(() => null);
      if (res.ok && data?.ok) {
        const nextTracks: TrackSettingsMap = data.settings?.tracks ?? validatedTracks;
        setSettings((prev) =>
          prev
            ? {
                ...prev,
                adminContact: data.settings?.adminContact ?? trimmedContact,
                defaultGroupMode: data.settings?.defaultGroupMode ?? defaultGroupModeInput,
                kursQuestionTimeSeconds:
                  data.settings?.kursQuestionTimeSeconds ?? Number(kursQuestionTimeInput),
                tracks: nextTracks,
              }
            : prev
        );
        setTrackDrafts(toTrackDrafts(nextTracks));
        setSuccessMsg("Barcha global va kurs bo'limi sozlamalari muvaffaqiyatli saqlandi.");
        void fetchSettingsAndLogs();
      } else {
        setError(data?.message || "Sozlamalarni saqlashda xatolik yuz berdi.");
      }
    } catch {
      setError("Server bilan bog'lanishda xatolik yuz berdi.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="app-layout">
      <Sidebar isOpen={sidebarOpen} onClose={() => setSidebarOpen(false)} />

      <div className="main-content">
        <Header
          title="Sozlamalar & Audit Tarixi"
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
          <div style={{ marginBottom: "1.5rem" }}>
            <h1 style={{ fontSize: "1.5rem", fontWeight: 700 }}>⚙️ Bot Sozlamalari & Kurs Bo&apos;limlari</h1>
            <p style={{ color: "var(--text-secondary)", fontSize: "0.875rem" }}>
              Ikki qobiqli tizim, har bir kurs bo&apos;limi taymeri / o&apos;tish foizi hamda admin harakatlari tarixi
            </p>
          </div>

          {error && <div className="alert alert-danger" style={{ marginBottom: "1.5rem" }}>{error}</div>}
          {successMsg && <div className="alert alert-success" style={{ marginBottom: "1.5rem" }}>{successMsg}</div>}

          <form onSubmit={handleSaveSettings}>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 320px), 1fr))", gap: "1.5rem", marginBottom: "1.5rem" }}>
              <div className="content-card" style={{ marginBottom: 0 }}>
                <div className="card-header">
                  <h3 className="card-title">🛡️ Qobiq va Shaxsiy Chat Sozlamalari</h3>
                  <span className="badge badge-success">Global</span>
                </div>
                <div style={{ padding: "1.25rem", display: "flex", flexDirection: "column", gap: "1rem" }}>
                  <div>
                    <label className="form-label" htmlFor="adminContactInput">
                      Admin aloqa ma&apos;lumoti
                    </label>
                    <input
                      id="adminContactInput"
                      type="text"
                      className="form-input"
                      value={adminContactInput}
                      onChange={(e) => setAdminContactInput(e.target.value)}
                      placeholder="@diyorbek_jabborov"
                      required
                    />
                  </div>

                  <div>
                    <label className="form-label" htmlFor="defaultGroupModeSelect">
                      Yangi guruhlar uchun sukut bo&apos;yicha rejim
                    </label>
                    <select
                      id="defaultGroupModeSelect"
                      className="form-input"
                      value={defaultGroupModeInput}
                      onChange={(e) =>
                        setDefaultGroupModeInput(
                          e.target.value === "ochiq_emas" ? "ochiq_emas" : "asosiy"
                        )
                      }
                    >
                      <option value="asosiy">🟢 Asosiy (@jdaquizkod ommaviy)</option>
                      <option value="ochiq_emas">⚪ O&apos;chirilgan (admin yoqmaguncha javob bermaydi)</option>
                    </select>
                  </div>

                  <div>
                    <label className="form-label" htmlFor="kursQuestionTimeSelect">
                      Zaxira kurs taymeri (bo&apos;lim taymeri belgilanmaganda)
                    </label>
                    <select
                      id="kursQuestionTimeSelect"
                      className="form-input"
                      value={kursQuestionTimeInput}
                      onChange={(e) => setKursQuestionTimeInput(Number(e.target.value))}
                    >
                      {[20, 21, 22, 23, 24, 25].map((sec) => (
                        <option key={sec} value={sec}>
                          ⏱ {sec} soniya{sec === 25 ? " (standart)" : ""}
                        </option>
                      ))}
                    </select>
                    <div style={{ fontSize: "0.73rem", color: "var(--text-muted)", marginTop: "4px" }}>
                      ℹ️ Asosiy ishchi taymer pastdagi «Kurs Bo&apos;limlari Kesimida Sozlamalar» kartochkalaridan olinadi.
                    </div>
                  </div>
                </div>
              </div>

              <div className="content-card" style={{ marginBottom: 0 }}>
                <div className="card-header">
                  <h3 className="card-title">⚡ Tizim Parametrlari & Xavfsizlik</h3>
                </div>
                <div style={{ padding: "1.25rem", display: "flex", flexDirection: "column", gap: "0.75rem" }}>
                  <div style={{ display: "flex", justifyContent: "space-between", padding: "0.5rem 0", borderBottom: "1px solid var(--border-color)" }}>
                    <span style={{ color: "var(--text-secondary)", fontSize: "0.85rem" }}>Asosiy qobiq savol taymeri:</span>
                    <b style={{ color: "#38bdf8" }}>{settings?.defaultQuestionTimeSeconds ?? 20} soniya</b>
                  </div>
                  <div style={{ display: "flex", justifyContent: "space-between", padding: "0.5rem 0", borderBottom: "1px solid var(--border-color)" }}>
                    <span style={{ color: "var(--text-secondary)", fontSize: "0.85rem" }}>Telegram Bot Username:</span>
                    <b>@{settings?.botUsername ?? "jdakimyoquizbot"}</b>
                  </div>
                  <div style={{ display: "flex", justifyContent: "space-between", padding: "0.5rem 0", borderBottom: "1px solid var(--border-color)" }}>
                    <span style={{ color: "var(--text-secondary)", fontSize: "0.85rem" }}>Asosiy Admin Google:</span>
                    <b style={{ color: "#059669" }}>{settings?.adminGoogleEmail ?? "diyorbekjabborov84@gmail.com"}</b>
                  </div>
                  <div style={{ display: "flex", justifyContent: "space-between", padding: "0.5rem 0" }}>
                    <span style={{ color: "var(--text-secondary)", fontSize: "0.85rem" }}>Tizim Muhiti:</span>
                    <span className="badge badge-next">{settings?.environment || "production"}</span>
                  </div>
                </div>
              </div>
            </div>

            {/* Har bir kurs bo'limi uchun individual sozlamalar */}
            <div className="content-card" style={{ marginBottom: "1.5rem" }}>
              <div className="card-header">
                <div>
                  <h3 className="card-title">📚 Kurs Bo&apos;limlari Kesimida Sozlamalar</h3>
                  <p style={{ fontSize: "0.8rem", color: "var(--text-secondary)", marginTop: "2px" }}>
                    Har bir bo&apos;limni alohida vaqtincha yopish, savol taymeri (15–60s) va o&apos;tish chegarasini (50–100%) sozlash
                  </p>
                </div>
                <button type="submit" className="btn btn-primary" disabled={saving}>
                  {saving ? "⏳ Saqlanmoqda..." : "💾 Barcha sozlamalarni saqlash"}
                </button>
              </div>

              <div style={{ padding: "1.25rem", display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 270px), 1fr))", gap: "1rem" }}>
                {KURS_TRACKS_UI.map((meta) => {
                  const t = tracksInput[meta.id];
                  return (
                    <div
                      key={meta.id}
                      style={{
                        background: "var(--bg-primary)",
                        border: `1px solid ${t.enabled ? "var(--border-color)" : "rgba(239,68,68,0.4)"}`,
                        borderRadius: "var(--radius-sm)",
                        padding: "1rem",
                        display: "flex",
                        flexDirection: "column",
                        gap: "0.85rem",
                      }}
                    >
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "0.5rem" }}>
                        <div style={{ fontWeight: 700, fontSize: "0.95rem" }}>
                          {meta.icon} {meta.shortTitle}
                        </div>
                        <label style={{ display: "flex", alignItems: "center", gap: "0.4rem", cursor: "pointer", fontSize: "0.8rem" }}>
                          <input
                            type="checkbox"
                            checked={t.enabled}
                            onChange={(e) => updateTrackField(meta.id, "enabled", e.target.checked)}
                          />
                          <span className={t.enabled ? "badge badge-success" : "badge badge-danger"}>
                            {t.enabled ? "Faol" : "Yopiq"}
                          </span>
                        </label>
                      </div>

                      <div>
                        <label className="form-label" htmlFor={`time-${meta.id}`}>
                          Savol vaqti (15–60 soniya)
                        </label>
                        <input
                          id={`time-${meta.id}`}
                          type="number"
                          min={15}
                          max={60}
                          className="form-input"
                          value={trackDrafts[meta.id].questionTimeSeconds}
                          onChange={(e) =>
                            updateTrackDraft(meta.id, "questionTimeSeconds", e.target.value)
                          }
                        />
                      </div>

                      <div>
                        <label className="form-label" htmlFor={`pass-${meta.id}`}>
                          O&apos;tish chegarasi (50–100%)
                        </label>
                        <input
                          id={`pass-${meta.id}`}
                          type="number"
                          min={50}
                          max={100}
                          className="form-input"
                          value={trackDrafts[meta.id].passThresholdPercent}
                          onChange={(e) =>
                            updateTrackDraft(meta.id, "passThresholdPercent", e.target.value)
                          }
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </form>

          {/* 2. Admin harakatlari jurnali */}
          <div className="content-card">
            <div className="card-header">
              <h3 className="card-title">🛡️ Admin Harakatlari Jurnali (Audit Log)</h3>
              <button
                type="button"
                onClick={fetchSettingsAndLogs}
                className="btn btn-outline"
                style={{ fontSize: "0.8rem", padding: "0.35rem 0.75rem" }}
              >
                🔄 Yangilash
              </button>
            </div>
            <div className="table-responsive">
              {loading ? (
                <div style={{ padding: "3rem", textAlign: "center", color: "var(--text-muted)" }}>
                  ⏳ Loglar yuklanmoqda...
                </div>
              ) : auditLogs.length === 0 ? (
                <div style={{ padding: "3rem", textAlign: "center", color: "var(--text-muted)" }}>
                  Hozircha hech qanday admin amallari qayd etilmagan.
                </div>
              ) : (
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Vaqt</th>
                      <th>Admin</th>
                      <th>Amal (Action)</th>
                      <th>Tafsilotlar</th>
                    </tr>
                  </thead>
                  <tbody>
                    {auditLogs.map((log, idx) => (
                      <tr key={log.id || idx}>
                        <td style={{ fontSize: "0.8rem", whiteSpace: "nowrap" }}>
                          {new Date(log.timestamp).toLocaleString("uz-UZ")}
                        </td>
                        <td>
                          <b>{log.admin}</b>
                        </td>
                        <td>
                          <span
                            className={
                              log.action.includes("BROADCAST") || log.action.includes("LAUNCH")
                                ? "badge badge-success"
                                : log.action.includes("SETTINGS") ||
                                  log.action.includes("MODE") ||
                                  log.action.includes("ACCESS") ||
                                  log.action.includes("CONFIG")
                                ? "badge badge-warning"
                                : "badge badge-next"
                            }
                            style={{ fontSize: "0.725rem" }}
                          >
                            {log.action}
                          </span>
                        </td>
                        <td style={{ fontSize: "0.8rem", color: "var(--text-secondary)" }}>
                          {log.details ? (
                            <span>
                              {Object.entries(log.details)
                                .map(([k, v]) => `${k}: ${typeof v === "object" ? JSON.stringify(v) : v}`)
                                .join(" | ")}
                            </span>
                          ) : (
                            "—"
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </main>
      </div>
    </div>
  );
}
