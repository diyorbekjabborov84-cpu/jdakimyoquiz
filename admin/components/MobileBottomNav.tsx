"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  IconDashboard,
  IconMegaphone,
  IconMenu,
  IconTrending,
  IconUsers,
} from "./Icons";

const tabs = [
  { href: "/", label: "Asosiy", Icon: IconDashboard },
  { href: "/groups", label: "Guruhlar", Icon: IconUsers },
  { href: "/kurs-analitika", label: "Analitika", Icon: IconTrending },
  { href: "/broadcast", label: "E’lon", Icon: IconMegaphone },
];

export default function MobileBottomNav() {
  const pathname = usePathname();
  if (!pathname || pathname.startsWith("/login")) {
    return null;
  }

  const openSidebar = () => {
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("toggle-mobile-sidebar"));
    }
  };

  return (
    <nav className="mobile-bottom-nav" aria-label="Mobil navigatsiya">
      {tabs.map(({ href, label, Icon }) => {
        const isActive =
          pathname === href || (href !== "/" && pathname.startsWith(`${href}/`));
        return (
          <Link
            key={href}
            href={href}
            className={`mobile-tab ${isActive ? "active" : ""}`}
          >
            <span className="mobile-tab-icon">
              <Icon size={20} />
            </span>
            <span className="mobile-tab-label">{label}</span>
          </Link>
        );
      })}
      <button
        type="button"
        onClick={openSidebar}
        className="mobile-tab"
        aria-label="Barcha bo‘limlar"
      >
        <span className="mobile-tab-icon">
          <IconMenu size={20} />
        </span>
        <span className="mobile-tab-label">Menyu</span>
      </button>
    </nav>
  );
}
