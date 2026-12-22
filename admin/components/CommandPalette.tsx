"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { IconArrowRight, IconSearch, IconX } from "./Icons";

interface SearchEntry {
  id: string;
  group: string;
  title: string;
  subtitle?: string;
  href: string;
}

const STATIC_PAGES: SearchEntry[] = [
  { id: "p-home", group: "Bo‘limlar", title: "Bosh sahifa", subtitle: "KPI, grafiklar va jonli testlar", href: "/" },
  { id: "p-groups", group: "Bo‘limlar", title: "Guruhlar va Oqimlar", subtitle: "Guruh rejimlari va ochiq darslar", href: "/groups" },
  { id: "p-kurs-test", group: "Bo‘limlar", title: "Kurs testlari", subtitle: "Kimyo 0 dan va Organik kimyo darslari", href: "/kurs-testlari" },
  { id: "p-kurs-users", group: "Bo‘limlar", title: "Kurs ishtirokchilari", subtitle: "Yopiq kurs o‘quvchilari va oqimlar", href: "/kurs-ishtirokchilari" },
  { id: "p-kurs-ana", group: "Bo‘limlar", title: "Kurs analitikasi", subtitle: "O‘zlashtirish, passivlar va CSV eksport", href: "/kurs-analitika" },
  { id: "p-quizzes", group: "Bo‘limlar", title: "Ommaviy quizlar katalogi", subtitle: "73 ta umumiy test va savollar ko‘rinishi", href: "/quizzes" },
  { id: "p-users", group: "Bo‘limlar", title: "Foydalanuvchilar & VIP", subtitle: "Shaxsiy test ruxsati va to‘g‘ridan-to‘g‘ri xabar", href: "/users" },
  { id: "p-results", group: "Bo‘limlar", title: "Natijalar & Reyting", subtitle: "Yakunlangan sessiyalar va peshqadamlar", href: "/results" },
  { id: "p-broadcast", group: "Bo‘limlar", title: "Xabarnoma yuborish (Broadcast)", subtitle: "Guruh va foydalanuvchilarga e’lon tarqatish", href: "/broadcast" },
  { id: "p-settings", group: "Bo‘limlar", title: "Sozlamalar & Audit", subtitle: "Bot vaqtlari, o‘tish foizi va audit jurnali", href: "/settings" },
];

export function openCommandPalette() {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("open-command-palette"));
  }
}

export default function CommandPalette() {
  const router = useRouter();
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [dynamicEntries, setDynamicEntries] = useState<SearchEntry[]>([]);
  const [loadingData, setLoadingData] = useState(false);
  const lastFetchedRef = useRef(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        if (pathname === "/login") return;
        e.preventDefault();
        setOpen((prev) => !prev);
      } else if (e.key === "Escape" && open) {
        setOpen(false);
      }
    };
    const onCustomOpen = () => {
      if (pathname !== "/login") setOpen(true);
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("open-command-palette", onCustomOpen);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("open-command-palette", onCustomOpen);
    };
  }, [open, pathname]);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setSelectedIdx(0);
    setTimeout(() => inputRef.current?.focus(), 20);

    // 60 soniya ichida qayta yuklamaymiz
    if (Date.now() - lastFetchedRef.current < 60_000 && dynamicEntries.length > 0) {
      return;
    }

    let cancelled = false;
    setLoadingData(true);
    Promise.all([
      fetch("/api/quizzes", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).catch(() => null),
      fetch("/api/groups?limit=60", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).catch(() => null),
      fetch("/api/kurs/darslar", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).catch(() => null),
      fetch("/api/users?limit=60", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).catch(() => null),
    ])
      .then(([quizzesRes, groupsRes, kursRes, usersRes]) => {
        if (cancelled) return;
        const items: SearchEntry[] = [];
        for (const g of groupsRes?.groups || []) {
          items.push({
            id: `g-${g.chatId}`,
            group: "Guruhlar",
            title: g.title || String(g.chatId),
            subtitle: `${g.cohortLabel ? `${g.cohortLabel} · ` : ""}${g.chatId}`,
            href: `/groups`,
          });
        }
        for (const d of kursRes?.darslar || []) {
          items.push({
            id: `k-${d.quizId}`,
            group: "Kurs darslari",
            title: `${d.dars}-dars: ${d.mavzu}`,
            subtitle: `${d.quizId} · ${d.testlarSoni} ta savol`,
            href: `/kurs-testlari`,
          });
        }
        for (const q of quizzesRes?.quizzes || []) {
          items.push({
            id: `q-${q.id}`,
            group: "Ommaviy testlar",
            title: `${q.id} — ${q.title}`,
            subtitle: `${q.questionsCount} ta savol · ${q.bolim}`,
            href: `/quizzes`,
          });
        }
        for (const u of usersRes?.users || []) {
          const name = [u.firstName, u.lastName].filter(Boolean).join(" ").trim() || String(u.userId);
          items.push({
            id: `u-${u.userId}`,
            group: "Foydalanuvchilar",
            title: name,
            subtitle: `${u.username ? `@${u.username} · ` : ""}ID: ${u.userId}`,
            href: `/users`,
          });
        }
        setDynamicEntries(items);
        lastFetchedRef.current = Date.now();
      })
      .finally(() => {
        if (!cancelled) setLoadingData(false);
      });

    return () => {
      cancelled = true;
    };
  }, [open]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const all = [...STATIC_PAGES, ...dynamicEntries];
    if (!q) return STATIC_PAGES;
    return all
      .filter((item) => {
        const hay = `${item.title} ${item.subtitle || ""} ${item.group}`.toLowerCase();
        return hay.includes(q);
      })
      .slice(0, 14);
  }, [query, dynamicEntries]);

  useEffect(() => {
    setSelectedIdx(0);
  }, [query]);

  if (!open) return null;

  const navigate = (entry: SearchEntry) => {
    setOpen(false);
    router.push(entry.href);
  };

  const onInputKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setSelectedIdx((i) => Math.min(filtered.length - 1, i + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setSelectedIdx((i) => Math.max(0, i - 1));
    } else if (e.key === "Enter" && filtered[selectedIdx]) {
      e.preventDefault();
      navigate(filtered[selectedIdx]);
    }
  };

  return (
    <div className="cmdk-overlay" onClick={() => setOpen(false)}>
      <div className="cmdk-dialog" onClick={(e) => e.stopPropagation()}>
        <div className="cmdk-header">
          <IconSearch size={18} style={{ color: "var(--text-muted)", flexShrink: 0 }} />
          <input
            ref={inputRef}
            type="text"
            className="cmdk-input"
            placeholder="Bo‘lim, guruh, o‘quvchi ID, dars yoki test kodi (OK1, KURS_D01)..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onInputKeyDown}
          />
          <button type="button" className="cmdk-esc" onClick={() => setOpen(false)} aria-label="Yopish">
            <IconX size={15} />
          </button>
        </div>

        <div className="cmdk-list">
          {filtered.length === 0 ? (
            <div className="cmdk-empty">
              {loadingData ? "Ma’lumotlar yuklanmoqda..." : "Hech narsa topilmadi."}
            </div>
          ) : (
            filtered.map((item, idx) => (
              <button
                key={item.id}
                type="button"
                className={`cmdk-item ${idx === selectedIdx ? "selected" : ""}`}
                onMouseEnter={() => setSelectedIdx(idx)}
                onClick={() => navigate(item)}
              >
                <div style={{ minWidth: 0, textAlign: "left" }}>
                  <div className="cmdk-item-title">{item.title}</div>
                  {item.subtitle && <div className="cmdk-item-sub">{item.subtitle}</div>}
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: "0.45rem", flexShrink: 0 }}>
                  <span className="cmdk-group-tag">{item.group}</span>
                  <IconArrowRight size={14} style={{ color: "var(--text-muted)" }} />
                </div>
              </button>
            ))
          )}
        </div>

        <div className="cmdk-footer">
          <span>↑↓ tanlash · Enter ochish · Esc yopish</span>
          {loadingData && <span>Katalog yangilanmoqda...</span>}
        </div>
      </div>
    </div>
  );
}
