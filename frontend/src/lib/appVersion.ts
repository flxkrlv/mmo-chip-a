import { chipDesktop } from "../desktop/desktop";

/** Compile-time version from frontend/package.json (kept in sync by version:set). */
export function buildVersion(): string {
  return typeof __APP_VERSION__ === "string" && __APP_VERSION__ ? __APP_VERSION__ : "unknown";
}

/**
 * Current app version. Desktop shells answer from the native binary (the
 * packaged version), the web build asks the backend, and both fall back to
 * the compiled-in frontend version when neither is reachable.
 */
export async function fetchAppVersion(): Promise<string> {
  try {
    const info = await chipDesktop?.info();
    if (info?.version) return info.version;
  } catch {
    // Fall through to the backend / build fallback.
  }
  try {
    const response = await fetch("/api/health", { credentials: "same-origin" });
    if (response.ok) {
      const body = (await response.json()) as { version?: unknown };
      if (typeof body.version === "string" && body.version) return body.version;
    }
  } catch {
    // Offline or non-JSON health reply: use the build version.
  }
  return buildVersion();
}
