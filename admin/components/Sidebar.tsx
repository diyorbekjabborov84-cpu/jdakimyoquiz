"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  IconBook,
  IconDashboard,
  IconFlask,
  IconGraduation,
  IconMegaphone,
  IconSettings,
  IconTrending,
  IconTrophy,
  IconUser,
  IconUsers,
} from "./Icons";

interface SidebarProps {
  isOpen: boolean;
  onClose: () => void;
}

const navSections = [
  {
    label: "Asosiy",
    items: [
      { href: "/", label: "Bosh sahifa", Icon: IconDashboard },
      { href: "/results", label: "Natijalar & Reyting", Icon: IconTrophy },
    ],
  },
  {
    label: "Yopiq Kurslar",
    items: [
      { href: "/groups", label: "Guruhlar & Oqimlar", Icon: IconUsers },
      { href: "/kurs-testlari", label: "Kurs testlari", Icon: IconBook },
      { href: "/kurs-ishtirokchilari", label: "Kurs ishtirokchilari", Icon: IconGraduation },
      { href: "/kurs-analitika", label: "Kurs analitikasi", Icon: IconTrending },
    ],
  },
  {
    label: "Ommaviy Bot",
    items: [
      { href: "/quizzes", label: "Ommaviy testlar", Icon: IconFlask },
      { href: "/users", label: "Foydalanuvchilar & VIP", Icon: IconUser },
    ],
  },
  {
    label: "Aloqa & Tizim",
    items: [
      { href: "/broadcast", label: "Xabarnoma yuborish", Icon: IconMegaphone },
      { href: "/settings", label: "Sozlamalar & Audit", Icon: IconSettings },
    ],
  },
];

export default function Sidebar({ isOpen, onClose }: SidebarProps) {
  const pathname = usePathname();
  const [localOpen, setLocalOpen] = useState(false);

  useEffect(() => {
    const onToggle = () => setLocalOpen((prev) => !prev);
    window.addEventListener("toggle-mobile-sidebar", onToggle);
    return () => window.removeEventListener("toggle-mobile-sidebar", onToggle);
  }, []);

  useEffect(() => {
    setLocalOpen(false);
  }, [pathname]);

  const effectiveOpen = isOpen || localOpen;
  const handleClose = () => {
    setLocalOpen(false);
    onClose();
  };

  return (
    <>
      {effectiveOpen && <div className="sidebar-backdrop" onClick={handleClose} />}
      <aside className={`sidebar ${effectiveOpen ? "open" : ""}`}>
        <div className="sidebar-header">
          <div className="logo-badge">
            <IconFlask size={20} />
          </div>
          <div className="logo-text">
            <h1>JDA Kimyo Quiz</h1>
            <span>Boshqaruv markazi</span>
          </div>
        </div>

        <nav className="sidebar-nav">
          {navSections.map((section) => (
            <div key={section.label} className="nav-section">
              <div className="nav-section-label">{section.label}</div>
              {section.items.map(({ href, label, Icon }) => {
                const isActive =
                  pathname === href ||
                  (href !== "/" && pathname.startsWith(`${href}/`));
                return (
                  <Link
                    key={href}
                    href={href}
                    className={`nav-link ${isActive ? "active" : ""}`}
                    onClick={handleClose}
                  >
                    <div className="nav-item-left">
                      <Icon size={17} />
                      <span>{label}</span>
                    </div>
                  </Link>
                );
              })}
            </div>
          ))}
        </nav>

        <div className="sidebar-footer">
          <div style={{ display: "flex", alignItems: "center", gap: "0.45rem", fontWeight: 600, color: "var(--text-secondary)" }}>
            <span className="live-dot live-dot-green" />
            <span>Tizim faol</span>
          </div>
          <div style={{ marginTop: "4px", fontSize: "0.7rem" }}>
            JDA Kimyo · Render &amp; Firestore
          </div>
        </div>
      </aside>
    </>
  );
}
