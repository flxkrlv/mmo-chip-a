import { useCallback, useState } from "react";
import { NavLink, useLocation, useNavigate } from "react-router-dom";
import { BrandMark, Ic } from "../../icons";
import { withShortcut } from "../../lib/hotkeys";
import { useAuth } from "../../state/auth";
import { useSession } from "../../state/session";
import { isDesktopApp, WindowControls } from "../../desktop/desktop";
import { OnlineUsersPanel } from "./OnlineUsersPanel";
import { useI18n } from "../../i18n/useI18n";
import type { TranslationKey } from "../../i18n";

// `die` controls how the active die is carried into the tab's URL:
//   "none"  — never (Library is the chooser)
//   "param" — path param (/die/:dieId)
//   "query" — ?die=<id> (other phases; harmless if unused yet)
// `hotkey` mirrors NAV_HOTKEYS (handled in App.tsx) for the tab tooltip.
const PHASE_TABS: Array<{
  path: string;
  labelKey: TranslationKey;
  end?: boolean;
  die: "none" | "param" | "query";
  hotkey?: string;
  /** Extra pathnames that keep this top-level tab active. */
  match?: string[];
}> = [
  { path: "/", labelKey: "shell:tabs.library", end: true, die: "none" },
  { path: "/die", labelKey: "shell:tabs.dieViewer", die: "param", hotkey: "Shift+1" },
  { path: "/merge", labelKey: "shell:tabs.mergeCells", die: "query", hotkey: "Shift+2" },
  { path: "/re", labelKey: "shell:tabs.reCell", die: "query", hotkey: "Shift+3" },
  { path: "/code", labelKey: "shell:tabs.code", die: "query", hotkey: "Shift+4" },
  { path: "/analog-netlist", labelKey: "shell:tabs.netlistAnalog", die: "query", hotkey: "Shift+5" },
  { path: "/spice-sim", labelKey: "shell:tabs.spiceSim", die: "query" },
  { path: "/ic-package", labelKey: "shell:tabs.pinPlanner", die: "query" },
  { path: "/images", labelKey: "shell:tabs.images", die: "query", hotkey: "Shift+6", match: ["/images", "/workspace"] }
];

function tabTarget(
  tab: (typeof PHASE_TABS)[number],
  dieId: string | null
): string {
  if (!dieId || tab.die === "none") return tab.path;
  if (tab.die === "param") return `/die/${dieId}`;
  return `${tab.path}?die=${encodeURIComponent(dieId)}`;
}

type Props = {
  breadcrumb?: string;
  meta?: string;
  savedAgo?: string;
  onUndo?: () => void;
  onRedo?: () => void;
  canUndo?: boolean;
  canRedo?: boolean;
};

export function TopBar({ breadcrumb, meta, savedAgo, onUndo, onRedo, canUndo, canRedo }: Props) {
  const showHistory = !!(onUndo || onRedo);
  const dieId = useSession((s) => s.dieId);
  const { username, clearAuth } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const { t } = useI18n();
  const [showUserMenu, setShowUserMenu] = useState(false);

  const handleLogout = useCallback(() => {
    clearAuth();
    setShowUserMenu(false);
    navigate("/login", { replace: true });
  }, [clearAuth, navigate]);

  return (
    <div
      className="titlebar-host"
      style={{
        height: 38,
        borderBottom: "1px solid var(--l2)",
        background: "var(--card)",
        display: "flex",
        alignItems: "center",
        padding: "0 12px",
        gap: 14,
        flex: "0 0 auto"
      }}
    >
      {/* Frameless: the container itself is the drag region (see global.css);
          every child opts out via CSS, so tabs and menus stay clickable. */}
      <div style={{ display: "flex", alignItems: "center", gap: 9 }}>
        <BrandMark style={{ flex: "0 0 auto" }} />
        <div
          className="m"
          style={{ fontSize: 11.5, fontWeight: 600, color: "var(--ink)", letterSpacing: 0.6 }}
        >
          MMO<span style={{ color: "var(--ink3)" }}>·</span>CHIP-A
        </div>
      </div>
      <Divider />
      <nav className="row" style={{ gap: 0 }}>
        {PHASE_TABS.map((tab) => {
          const label = t(tab.labelKey);
          const matched = tab.match?.includes(location.pathname) ?? false;
          const target = matched ? `${location.pathname}${location.search}` : tabTarget(tab, dieId);
          return (
            <NavLink
              key={tab.path}
              to={target}
              end={tab.end}
              title={tab.hotkey ? withShortcut(label, tab.hotkey) : undefined}
              className={({ isActive }) => "tab" + (isActive || matched ? " on" : "")}
            >
              {label}
            </NavLink>
          );
        })}
      </nav>
      {(breadcrumb || meta) && (
        <>
          <Divider />
          <div className="row" style={{ gap: 6 }}>
            {breadcrumb && (
              <span
                className="m"
                style={{ fontSize: 11, color: "var(--ink2)", fontWeight: 500 }}
              >
                {breadcrumb}
              </span>
            )}
            {meta && (
              <span className="m" style={{ fontSize: 10.5, color: "var(--ink3)" }}>
                · {meta}
              </span>
            )}
          </div>
        </>
      )}
      <div style={{ flex: 1 }} />
      {showHistory && (
        <>
          <button
            className="btn ghost"
            title={t("shell:tooltips.undo")}
            onClick={onUndo}
            disabled={!onUndo || canUndo === false}
          >
            {Ic.undo}
          </button>
          <button
            className="btn ghost"
            title={t("shell:tooltips.redo")}
            onClick={onRedo}
            disabled={!onRedo || canRedo === false}
          >
            {Ic.redo}
          </button>
        </>
      )}
      {savedAgo && (
        <>
          {showHistory && <Divider />}
          <span className="m" style={{ fontSize: 10.5, color: "var(--ink3)" }}>
            {savedAgo}
          </span>
        </>
      )}

      <button
        className="btn ghost"
        title={t("shell:tooltips.projectSettings")}
        onClick={() => window.dispatchEvent(new CustomEvent("toggle-global-settings"))}
        style={{ fontSize: 12, color: "var(--ink3)" }}
      >
        ⚙
      </button>
      <button
        className="btn ghost"
        title={t("shell:tooltips.keyboardShortcuts")}
        onClick={() => window.dispatchEvent(new CustomEvent("toggle-shortcuts"))}
        style={{ fontSize: 12, fontWeight: 600, color: "var(--ink3)" }}
      >
        ?
      </button>

      {/* Online users */}
      <OnlineUsersPanel />

      {/* User menu */}
      {username && (
        <div style={{ position: "relative" }}>
          <button
            className="btn ghost"
            onClick={() => setShowUserMenu((v) => !v)}
            style={{ fontSize: 11, fontWeight: 500, gap: 4, display: "flex", alignItems: "center" }}
            title={t("shell:tooltips.signedInAs", { username })}
          >
            <span style={{
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              width: 18,
              height: 18,
              borderRadius: "50%",
              background: "var(--accent)",
              color: "var(--accentFg, #fff)",
              fontSize: 9,
              fontWeight: 700
            }}>
              {username[0].toUpperCase()}
            </span>
            <span>{username}</span>
          </button>

          {showUserMenu && (
            <>
              <div
                style={{ position: "fixed", inset: 0, zIndex: 99 }}
                onClick={() => setShowUserMenu(false)}
              />
              <div
                style={{
                  position: "absolute",
                  right: 0,
                  top: "100%",
                  marginTop: 4,
                  background: "var(--card)",
                  border: "1px solid var(--l2)",
                  borderRadius: 6,
                  boxShadow: "0 4px 12px rgba(0,0,0,0.3)",
                  zIndex: 100,
                  minWidth: 120,
                  overflow: "hidden"
                }}
              >
                  <div
                    onClick={handleLogout}
                    style={{
                      padding: "6px 12px",
                      fontSize: 11.5,
                      cursor: "pointer",
                      color: "var(--bad)"
                    }}
                    className="hover-bg"
                  >
                    {t("shell:signOut")}
                  </div>
              </div>
            </>
          )}
        </div>
      )}

      {isDesktopApp() && (
        <>
          <Divider />
          <WindowControls />
        </>
      )}
    </div>
  );
}

function Divider() {
  return <div style={{ width: 1, height: 18, background: "var(--l2)" }} />;
}
