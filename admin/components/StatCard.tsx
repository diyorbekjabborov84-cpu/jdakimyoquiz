import React from "react";

interface StatCardProps {
  title: string;
  value: number | string;
  icon: React.ReactNode;
  description: string;
  tone?: "indigo" | "emerald" | "amber" | "purple";
}

export default function StatCard({
  title,
  value,
  icon,
  description,
  tone = "indigo",
}: StatCardProps) {
  const iconToneClass =
    tone === "emerald"
      ? "stat-icon stat-icon-emerald"
      : tone === "amber"
      ? "stat-icon stat-icon-amber"
      : tone === "purple"
      ? "stat-icon stat-icon-purple"
      : "stat-icon";

  return (
    <div className="stat-card">
      <div className="stat-header">
        <span>{title}</span>
        <span className={iconToneClass}>{icon}</span>
      </div>
      <div className="stat-value">{typeof value === "number" ? value.toLocaleString("uz-UZ") : value}</div>
      <div className="stat-desc">{description}</div>
    </div>
  );
}
