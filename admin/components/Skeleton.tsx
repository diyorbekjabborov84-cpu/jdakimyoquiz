"use client";

export function DashboardSkeleton() {
  return (
    <div>
      <div className="grid-cards">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="stat-card">
            <div className="skeleton" style={{ height: 14, width: "55%" }} />
            <div className="skeleton" style={{ height: 32, width: "40%", marginTop: 8 }} />
            <div className="skeleton" style={{ height: 12, width: "75%", marginTop: 6 }} />
          </div>
        ))}
      </div>
      <div className="charts-grid" style={{ marginBottom: "1.5rem" }}>
        <div className="content-card" style={{ padding: "1.25rem", marginBottom: 0 }}>
          <div className="skeleton" style={{ height: 16, width: "45%", marginBottom: 16 }} />
          <div className="skeleton" style={{ height: 170, width: "100%" }} />
        </div>
        <div className="content-card" style={{ padding: "1.25rem", marginBottom: 0 }}>
          <div className="skeleton" style={{ height: 16, width: "50%", marginBottom: 16 }} />
          <div className="skeleton" style={{ height: 170, width: "100%" }} />
        </div>
      </div>
      <div className="content-card" style={{ padding: "1.25rem" }}>
        <div className="skeleton" style={{ height: 18, width: "35%", marginBottom: 16 }} />
        <div className="skeleton" style={{ height: 42, width: "100%", marginBottom: 10 }} />
        <div className="skeleton" style={{ height: 42, width: "100%", marginBottom: 10 }} />
        <div className="skeleton" style={{ height: 42, width: "100%" }} />
      </div>
    </div>
  );
}

export function TableSkeleton({ rows = 5 }: { rows?: number }) {
  return (
    <div style={{ padding: "1.25rem", display: "flex", flexDirection: "column", gap: "0.7rem" }}>
      {Array.from({ length: rows }).map((_, idx) => (
        <div key={idx} className="skeleton" style={{ height: 40, width: "100%" }} />
      ))}
    </div>
  );
}
