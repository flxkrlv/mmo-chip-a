import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { Navigate, Route, Routes, useNavigate } from "react-router-dom";
import { eventKey, NAV_HOTKEYS } from "./lib/hotkeys";
import { shouldIgnoreShortcut } from "./lib/keyboard";
import { useAuth } from "./state/auth";
import { useSession } from "./state/session";
import { verify, checkAuthStatus } from "./api/auth";
import { subscribePresence } from "./api/annotationsWebSocket";
import { McpAccessPrompt } from "./components/McpAccessPrompt";
import { SettingsSync } from "./components/SettingsSync";
import { useNumericWheelStepping } from "./lib/numericWheel";

// Route-level code splitting: each page owns its heavy panels/workers and is
// loaded on first navigation. Named exports are mapped to the default shape
// React.lazy expects.
const LibraryPage = lazy(() =>
  import("./routes/LibraryPage").then((m) => ({ default: m.LibraryPage }))
);
const DieViewerPage = lazy(() =>
  import("./routes/DieViewerPage").then((m) => ({ default: m.DieViewerPage }))
);
const MergeCellsPage = lazy(() =>
  import("./routes/MergeCellsPage").then((m) => ({ default: m.MergeCellsPage }))
);
const RECellPage = lazy(() =>
  import("./routes/RECellPage").then((m) => ({ default: m.RECellPage }))
);
const CodePage = lazy(() =>
  import("./routes/CodePage").then((m) => ({ default: m.CodePage }))
);
const AnalogNetlistPage = lazy(() =>
  import("./routes/AnalogNetlistPage").then((m) => ({ default: m.AnalogNetlistPage }))
);
const IcPackagePage = lazy(() =>
  import("./routes/IcPackagePage").then((m) => ({ default: m.IcPackagePage }))
);
const SpiceSimulationPage = lazy(() =>
  import("./routes/SpiceSimulationPage").then((m) => ({
    default: m.SpiceSimulationPage
  }))
);
const LoginPage = lazy(() =>
  import("./routes/LoginPage").then((m) => ({ default: m.LoginPage }))
);
const ImagesPage = lazy(() =>
  import("./routes/ImagesPage").then((m) => ({ default: m.ImagesPage }))
);
const WorkspacePage = lazy(() =>
  import("./routes/WorkspacePage").then((m) => ({ default: m.WorkspacePage }))
);

function RouteFallback() {
  return (
    <div
      style={{
        height: "100%",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        background: "var(--bg)",
        color: "var(--ink3)",
        fontSize: 12
      }}
    >
      Loading…
    </div>
  );
}

/**
 * Tab navigation routes for the number hotkeys (1–5).
 * Mirrors TopBar.tsx's PHASE_TABS layout.
 */
const TAB_ROUTES: Array<{ path: string; die: "none" | "param" | "query" }> = [
  { path: "/", die: "none" },
  { path: "/die", die: "param" },
  { path: "/merge", die: "query" },
  { path: "/re", die: "query" },
  { path: "/code", die: "query" },
  { path: "/analog-netlist", die: "query" },
  { path: "/spice-sim", die: "query" },
  { path: "/ic-package", die: "query" },
  { path: "/images", die: "query" },
  { path: "/workspace", die: "query" },
];

function tabTarget(index: number, dieId: string | null): string {
  const tab = TAB_ROUTES[index];
  if (!tab) return "/";
  if (tab.die === "none" || !dieId) return tab.path;
  if (tab.die === "param") return `/die/${encodeURIComponent(dieId)}`;
  return `${tab.path}?die=${encodeURIComponent(dieId)}`;
}

function NavigationHotkeys() {
  const navigate = useNavigate();
  const dieId = useSession((s) => s.dieId);
  const dieIdRef = useRef(dieId);
  dieIdRef.current = dieId;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Ignore typing, IME composition, AltGr and open dialogs.
      if (shouldIgnoreShortcut(e)) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;

      // Navigation: Shift+1..5 (bare digits reserved for metal layer switching)
      if (e.shiftKey) {
        const idx = NAV_HOTKEYS[eventKey(e)];
        if (idx != null) {
          e.preventDefault();
          navigate(tabTarget(idx, dieIdRef.current));
          return;
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [navigate]);

  return null;
}

/** Auth gate: checks if auth is needed and if the user is logged in. */
function AuthGate({ children }: { children: React.ReactNode }) {
  const { token, setAuth, clearAuth } = useAuth();
  const [ready, setReady] = useState(false);
  const [needsLogin, setNeedsLogin] = useState(false);
  const wsCleanupRef = useRef<(() => void) | null>(null);

  // Connect presence WS only after auth is resolved
  useEffect(() => {
    if (ready && !needsLogin && !wsCleanupRef.current) {
      wsCleanupRef.current = subscribePresence();
    }
    return () => {
      if (wsCleanupRef.current) {
        wsCleanupRef.current();
        wsCleanupRef.current = null;
      }
    };
  }, [ready, needsLogin]);

  useEffect(() => {
    let cancelled = false;

    async function init() {
      try {
        const status = await checkAuthStatus();
        if (cancelled) return;

        if (!status.authEnabled) {
          // Auth disabled — set dev identity so components that need userId/username work
          setAuth("dev-token", "dev", "dev");
          setNeedsLogin(false);
          setReady(true);
          return;
        }

        if (token) {
          try {
            const v = await verify(token);
            if (cancelled) return;
            setAuth(token, v.userId, v.username);
            setNeedsLogin(false);
            setReady(true);
            return;
          } catch {
            // Token invalid — clear and show login
            clearAuth();
          }
        }

        setNeedsLogin(true);
        setReady(true);
      } catch {
        // Can't reach server at all — show login as fallback
        setNeedsLogin(true);
        setReady(true);
      }
    }

    init();
    return () => { cancelled = true; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  if (!ready) {
    return (
      <div
        style={{
          height: "100%",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          background: "var(--bg)",
          color: "var(--ink3)",
          fontSize: 12
        }}
      >
        Loading…
      </div>
    );
  }

  if (needsLogin && !token) {
    return <Navigate to="/login" replace />;
  }

  return (
    <>
      {children}
      <SettingsSync />
      <McpAccessPrompt />
    </>
  );
}

function PublicRoute({ children }: { children: React.ReactNode }) {
  const { token } = useAuth();
  if (token) {
    return <Navigate to="/" replace />;
  }
  return <>{children}</>;
}

export default function App() {
  useNumericWheelStepping();
  return (
    <>
      <NavigationHotkeys />
      <Suspense fallback={<RouteFallback />}>
        <Routes>
        <Route
          path="/login"
          element={
            <PublicRoute>
              <LoginPage />
            </PublicRoute>
          }
        />
        <Route
          path="/"
          element={
            <AuthGate>
              <LibraryPage />
            </AuthGate>
          }
        />
        <Route
          path="/die"
          element={
            <AuthGate>
              <DieViewerPage />
            </AuthGate>
          }
        />
        <Route
          path="/die/:dieId"
          element={
            <AuthGate>
              <DieViewerPage />
            </AuthGate>
          }
        />
        <Route
          path="/merge"
          element={
            <AuthGate>
              <MergeCellsPage />
            </AuthGate>
          }
        />
        <Route
          path="/re"
          element={
            <AuthGate>
              <RECellPage />
            </AuthGate>
          }
        />
        <Route
          path="/code"
          element={
            <AuthGate>
              <CodePage />
            </AuthGate>
          }
        />
        <Route
          path="/analog-netlist"
          element={
            <AuthGate>
              <AnalogNetlistPage />
            </AuthGate>
          }
        />
        <Route
          path="/spice-sim"
          element={
            <AuthGate>
              <SpiceSimulationPage />
            </AuthGate>
          }
        />
        <Route
          path="/ic-package"
          element={
            <AuthGate>
              <IcPackagePage />
            </AuthGate>
          }
        />
        <Route
          path="/images"
          element={
            <AuthGate>
              <ImagesPage />
            </AuthGate>
          }
        />
        <Route
          path="/workspace"
          element={
            <AuthGate>
              <WorkspacePage />
            </AuthGate>
          }
        />
          <Route path="*" element={<Navigate to="/login" replace />} />
        </Routes>
      </Suspense>
    </>
  );
}
