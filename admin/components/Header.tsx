"use client";

import { useRouter } from "next/navigation";
import { disableGoogleAutoSelectOnLogout } from "@/lib/google-login";
import { openCommandPalette } from "./CommandPalette";
import { IconLogOut, IconMenu, IconSearch } from "./Icons";

interface HeaderProps {
  title: string;
  adminUser?: { id: string | number; username?: string } | null;
  onMenuToggle: () => void;
}

export default function Header({ title, adminUser, onMenuToggle }: HeaderProps) {
  const router = useRouter();

  const handleLogout = async () => {
    disableGoogleAutoSelectOnLogout();
    try {
      await fetch("/api/auth/logout", { method: "POST" });
    } catch {
      // ignore
    }
    router.push("/login?logout=1");
  };

  return (
    <header className="top-header">
      <div className="header-left">
        <button type="button" className="menu-toggle" onClick={onMenuToggle} aria-label="Menyu">
          <IconMenu size={18} />
        </button>
        <h2 className="header-title">{title}</h2>
      </div>

      <div className="header-right">
        <button
          type="button"
          className="header-search-trigger"
          onClick={openCommandPalette}
          title="Tezkor qidiruv (Ctrl+K)"
        >
          <span style={{ display: "inline-flex", alignItems: "center", gap: "0.45rem" }}>
            <IconSearch size={15} />
            <span className="header-search-text">Tezkor qidiruv...</span>
          </span>
          <span className="kbd-hint">Ctrl K</span>
        </button>

        {adminUser && (
          <div className="admin-badge">
            <div className="admin-avatar">
              {adminUser.username ? adminUser.username[0].toUpperCase() : "A"}
            </div>
            <span>
              {adminUser.username ? adminUser.username.split("@")[0] : `ID: ${adminUser.id}`}
            </span>
          </div>
        )}

        <button
          type="button"
          className="btn btn-outline"
          onClick={handleLogout}
          title="Chiqish"
          style={{ padding: "0.42rem 0.72rem" }}
        >
          <IconLogOut size={15} />
          <span className="header-search-text">Chiqish</span>
        </button>
      </div>
    </header>
  );
}
