import { defineConfig } from "@playwright/test";
import os from "node:os";
import path from "node:path";

const repoRoot = process.cwd();
const e2eDataRoot = path.join(os.tmpdir(), "mmo-chip-registration-e2e-data");

function stringEnv(source: NodeJS.ProcessEnv): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(source)) {
    if (value !== undefined) result[key] = value;
  }
  return result;
}

const backendEnv: Record<string, string> = {
  ...stringEnv(process.env),
  CHIPTOOL_DATA_ROOT: e2eDataRoot,
  REGISTRATION_E2E_DATA_ROOT: e2eDataRoot,
  PORT: "3001",
  JWT_SECRET: "",
  MMOCHIP_TOKEN: ""
};
delete backendEnv.CHIPTOOL_HOST;

export default defineConfig({
  testDir: "./e2e",
  outputDir: path.join(repoRoot, "dist", "playwright-artifacts"),
  reporter: [
    ["list"],
    ["html", { outputFolder: path.join(repoRoot, "dist", "playwright-report"), open: "never" }]
  ],
  use: {
    baseURL: "http://127.0.0.1:5173",
    viewport: { width: 1600, height: 1000 },
    deviceScaleFactor: 2,
    trace: "retain-on-failure",
    screenshot: "only-on-failure"
  },
  workers: 1,
  fullyParallel: false,
  retries: 0,
  timeout: 300000,
  expect: { timeout: 20000 },
  webServer: [
    {
      command:
        "npm run registration:fixtures && npm run registration:e2e:seed && npx tsx backend/src/index.ts",
      url: "http://127.0.0.1:3001/api/health",
      reuseExistingServer: false,
      timeout: 180000,
      env: backendEnv,
      cwd: repoRoot
    },
    {
      command: "npm run dev -w frontend -- --port 5173 --strictPort --force",
      url: "http://127.0.0.1:5173",
      reuseExistingServer: false,
      timeout: 180000,
      env: stringEnv(process.env),
      cwd: repoRoot
    }
  ]
});
