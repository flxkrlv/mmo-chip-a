import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";

const viteConfig = readFileSync(
  new URL("../../../../vite.config.ts", import.meta.url),
  "utf8",
);
const linkScript = readFileSync(
  new URL("../../../../../scripts/link-netlistdraw-local.mjs", import.meta.url),
  "utf8",
);

describe("local NetlistDraw dev linking", () => {
  test("relink and rollback notify the running Vite server", () => {
    const rollback = readFileSync(new URL("../../../../../scripts/rollback-netlistdraw-local.mjs", import.meta.url), "utf8");
    for (const source of [linkScript, rollback, viteConfig]) {
      expect(source).toContain(".netlistdraw-linked");
    }
    expect(viteConfig).toContain("server.restart()");
    expect(viteConfig).toContain("unwatchFile(marker, changed)");
  });

  test("Vite serves rebuilt NetlistDraw packages without a stale prebundle", () => {
    expect(viteConfig).toMatch(
      /exclude:\s*\[[^\]]*"netlistdraw"[^\]]*"@netlistdraw\/react"/s,
    );
    expect(viteConfig).not.toMatch(
      /include:\s*\[[^\]]*"netlistdraw"[^\]]*"@netlistdraw\/react"/s,
    );
    expect(viteConfig).toContain("elkjs/lib/elk.bundled.js");
  });

  test("relinking clears both Vite dependency caches", () => {
    expect(linkScript).toContain('path.join(repoRoot, "frontend", "node_modules", ".vite")');
    expect(linkScript).toContain('path.join(repoRoot, "node_modules", ".vite")');
    expect(linkScript).toMatch(/rmSync\(cacheDir,\s*\{\s*recursive:\s*true,\s*force:\s*true\s*\}\)/);
  });
});
