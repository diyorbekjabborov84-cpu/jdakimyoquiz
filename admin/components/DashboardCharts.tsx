"use client";

import { useState } from "react";
import { getTrackUiMeta, KursTrackId } from "@/lib/kursMeta";
import { IconTrending, IconTrophy } from "./Icons";

export interface DashboardChartsPayload {
  activity14d: Array<{
    date: string;
    label: string;
    attempts: number;
    uniqueUsers: number;
  }>;
  topQuizzes: Array<{
    quizId: string;
    quizTitle: string;
    attempts: number;
    avgPercentage: number;
  }>;
  trackStats: Array<{
    trackId: KursTrackId;
    attempts: number;
    avgPercentage: number;
    passRate: number;
  }>;
  generatedAt: string;
}

export default function DashboardCharts({ charts }: { charts: DashboardChartsPayload | null }) {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  if (!charts) return null;

  const days = charts.activity14d || [];
  const maxAttempts = Math.max(1, ...days.map((d) => d.attempts));
  const total14d = days.reduce((acc, d) => acc + d.attempts, 0);
  const activeDay = hoveredIdx !== null ? days[hoveredIdx] : null;

  return (
    <div className="charts-grid">
      {/* 14-kunlik faollik grafigi */}
      <div className="content-card" style={{ marginBottom: 0 }}>
        <div className="card-header">
          <div>
            <h3 className="card-title">
              <IconTrending size={17} style={{ color: "var(--primary)" }} />
              Oxirgi 14 kunlik faollik
            </h3>
            <p style={{ fontSize: "0.77rem", color: "var(--text-muted)", marginTop: "2px" }}>
              {activeDay
                ? `${activeDay.label}: ${activeDay.attempts} ta urinish · ${activeDay.uniqueUsers} nafar o‘quvchi`
                : `Jami ${total14d.toLocaleString("uz-UZ")} ta test yechish qayd etildi`}
            </p>
          </div>
          <span className="badge badge-next">14 kun</span>
        </div>

        <div style={{ padding: "1.25rem 1.35rem 1rem" }}>
          <div
            style={{
              display: "grid",
              gridTemplateColumns: `repeat(${Math.max(1, days.length)}, minmax(0, 1fr))`,
              gap: "6px",
              alignItems: "end",
              height: "152px",
              paddingTop: "12px",
            }}
          >
            {days.map((d, idx) => {
              const pct = Math.max(d.attempts > 0 ? 10 : 4, Math.round((d.attempts / maxAttempts) * 100));
              const isHover = hoveredIdx === idx;
              const isToday = idx === days.length - 1;
              return (
                <div
                  key={d.date}
                  onMouseEnter={() => setHoveredIdx(idx)}
                  onMouseLeave={() => setHoveredIdx(null)}
                  style={{
                    display: "flex",
                    flexDirection: "column",
                    alignItems: "center",
                    height: "100%",
                    justifyContent: "flex-end",
                    gap: "6px",
                    cursor: "pointer",
                  }}
                >
                  <div
                    style={{
                      fontSize: "0.68rem",
                      fontWeight: 700,
                      color: isHover ? "var(--primary)" : "var(--text-muted)",
                      opacity: isHover || d.attempts === maxAttempts ? 1 : 0,
                      transition: "opacity 0.15s ease",
                      fontVariantNumeric: "tabular-nums",
                    }}
                  >
                    {d.attempts}
                  </div>
                  <div
                    style={{
                      width: "100%",
                      maxWidth: "28px",
                      height: `${pct}%`,
                      borderRadius: "6px 6px 3px 3px",
                      background:
                        d.attempts === 0
                          ? "#e2e8f0"
                          : isHover || isToday
                          ? "linear-gradient(180deg, #4f46e5 0%, #6366f1 100%)"
                          : "linear-gradient(180deg, #818cf8 0%, #a5b4fc 100%)",
                      transition: "height 0.25s ease, background 0.15s ease",
                    }}
                    title={`${d.label}: ${d.attempts} urinish (${d.uniqueUsers} o‘quvchi)`}
                  />
                  <span
                    style={{
                      fontSize: "0.66rem",
                      color: isToday ? "var(--primary)" : "var(--text-muted)",
                      fontWeight: isToday ? 700 : 500,
                      fontVariantNumeric: "tabular-nums",
                    }}
                  >
                    {idx % 2 === 0 || isToday ? d.label.slice(0, 2) : ""}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* Kurslar kesimi va TOP-5 testlar */}
      <div className="content-card" style={{ marginBottom: 0 }}>
        <div className="card-header">
          <div>
            <h3 className="card-title">
              <IconTrophy size={17} style={{ color: "var(--warning)" }} />
              Kurs o‘zlashtirishi &amp; TOP testlar
            </h3>
            <p style={{ fontSize: "0.77rem", color: "var(--text-muted)", marginTop: "2px" }}>
              Bo‘limlar bo‘yicha o‘rtacha natija va eng mashhur testlar
            </p>
          </div>
        </div>

        <div style={{ padding: "1.1rem 1.35rem", display: "flex", flexDirection: "column", gap: "0.95rem" }}>
          <div style={{ display: "flex", flexDirection: "column", gap: "0.65rem" }}>
            {charts.trackStats.map((t) => {
              const meta = getTrackUiMeta(t.trackId);
              return (
                <div key={t.trackId}>
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      fontSize: "0.78rem",
                      marginBottom: "4px",
                    }}
                  >
                    <span style={{ fontWeight: 600, color: "var(--text-primary)" }}>
                      {meta.shortTitle}
                    </span>
                    <span style={{ color: "var(--text-muted)", fontVariantNumeric: "tabular-nums" }}>
                      {t.attempts > 0
                        ? `O‘rtacha ${t.avgPercentage}% · O‘tish ${t.passRate}% (${t.attempts})`
                        : "Hali natija yo‘q"}
                    </span>
                  </div>
                  <div className="progress-track">
                    <div
                      className="progress-fill"
                      style={{
                        width: `${t.attempts > 0 ? Math.max(4, t.avgPercentage) : 0}%`,
                      }}
                    />
                  </div>
                </div>
              );
            })}
          </div>

          {charts.topQuizzes.length > 0 && (
            <div style={{ borderTop: "1px solid var(--border-color)", paddingTop: "0.8rem" }}>
              <div style={{ fontSize: "0.72rem", fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.05em", color: "var(--text-muted)", marginBottom: "0.5rem" }}>
                Eng ko‘p yechilgan testlar
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: "0.42rem" }}>
                {charts.topQuizzes.slice(0, 4).map((q, idx) => (
                  <div
                    key={q.quizId}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: "0.6rem",
                      fontSize: "0.8rem",
                    }}
                  >
                    <span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      <b style={{ color: "var(--primary)", marginRight: "6px" }}>{idx + 1}.</b>
                      {q.quizTitle}
                    </span>
                    <span className="badge badge-success" style={{ fontSize: "0.69rem" }}>
                      {q.attempts} ta · {q.avgPercentage}%
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
