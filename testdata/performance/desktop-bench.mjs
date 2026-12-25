// Gate 10 desktop shell benchmark: Electron vs Tauri 2 on the same backend.
//
// Launches each packaged shell in local mode on a free port with an isolated
// user-data profile, measures:
//   - healthMs:  spawn -> backend /api/health/ answers 200
//   - domMs:     spawn -> page document complete and #root rendered
//   - bridgeMs:  spawn -> window.chipDesktop.info() resolves with backendUrl
//   - ipcMs:     median/p95 of 30 sequential window.chipDesktop.info() round-trips
//   - idleMB:    summed working set of the shell's process tree 2.5 s after load
//   - closeMs:   window("close") -> shell process exited (and backend port closed)
// Cold = fresh profile; warm = second launch on the same profile.
//
// Results go to testdata/performance/.out/desktop-bench/<tag>/results.json.
//
//   node testdata/performance/desktop-bench.mjs --runs 5 --tag gate10
//   node testdata/performance/desktop-bench.mjs --electron-exe <path> --tauri-exe <path>
import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  rmSync,
  writeFileSync
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CDP, freePort, killTree, sleep } from "./lib/cdp.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..");

const argv = process.argv.slice(2);
const flag = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && i + 1 < argv.length ? argv[i + 1] : fallback;
};
const RUNS = Math.max(1, Number(flag("runs", "5")));
const TAG = flag("tag", "desktop-bench");
const OUT_DIR = path.resolve(flag("out", path.join(HERE, ".out", "desktop-bench", TAG)));
const ELECTRON_EXE = path.resolve(
  flag("electron-exe", path.join(ROOT, "desktop", "build", "dist", "win-unpacked", "mmo-chip.exe"))
);
const TAURI_EXE = path.resolve(
  flag(
    "tauri-exe",
    path.join(ROOT, "desktop-tauri", "build", "testdata", "portable-extracted", "mmo-chip.exe")
  )
);

const READY_TIMEOUT_MS = 60_000;
const CLOSE_TIMEOUT_MS = 20_000;
const IDLE_SETTLE_MS = 2_500;
const IPC_SAMPLES = 30;

if (!existsSync(ELECTRON_EXE)) {
  console.error(`desktop-bench: missing Electron exe: ${ELECTRON_EXE}`);
  process.exit(1);
}
if (!existsSync(TAURI_EXE)) {
  console.error(`desktop-bench: missing Tauri exe: ${TAURI_EXE}`);
  process.exit(1);
}

mkdirSync(OUT_DIR, { recursive: true });

const nowStamp = () => {
  const d = new Date();
  const p = (v, n = 2) => String(v).padStart(n, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
};

const percentile = (values, p) => {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, index)];
};
const median = (values) => percentile(values, 50);
const round = (value, digits = 1) =>
  value == null || !Number.isFinite(value) ? null : Number(value.toFixed(digits));

function baseEnv(extra) {
  const env = { ...process.env };
  for (const key of [
    "JWT_SECRET",
    "MMOCHECK_PORT",
    "MMOCHECK_ROLE",
    "MMOCHECK_BOOT_TRACE",
    "MMOCHECK_PORTABLE",
    "WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS"
  ]) {
    delete env[key];
  }
  return { ...env, ...extra };
}

async function readHealth(port, timeoutMs = 600) {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/health/`, {
      signal: AbortSignal.timeout(timeoutMs)
    });
    return response.ok;
  } catch {
    return false;
  }
}

async function waitForHealth(port, proc, startedAt) {
  const deadline = Date.now() + READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (proc.exitCode !== null) throw new Error(`shell exited early (${proc.exitCode})`);
    if (await readHealth(port)) return performance.now() - startedAt;
    await sleep(25);
  }
  throw new Error("backend health timeout");
}

async function getPageTarget(cdpPort, backendPort) {
  try {
    const response = await fetch(`http://127.0.0.1:${cdpPort}/json/list`, {
      signal: AbortSignal.timeout(1000)
    });
    if (!response.ok) return null;
    const list = await response.json();
    const needle = `:${backendPort}`;
    return (
      list.find(
        (entry) => entry.type === "page" && entry.webSocketDebuggerUrl && String(entry.url).includes(needle)
      ) ?? null
    );
  } catch {
    return null;
  }
}

async function evalValue(cdp, expression, awaitPromise = false) {
  const reply = await cdp.send(
    "Runtime.evaluate",
    { expression, awaitPromise, returnByValue: true },
    { timeoutMs: 10_000 }
  );
  if (reply.exceptionDetails) {
    throw new Error(reply.exceptionDetails.text ?? "evaluation failed");
  }
  return reply.result?.value;
}

function sampleTreeMemory(rootPid) {
  const script =
    "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,WorkingSetSize,PrivatePageCount | ConvertTo-Json -Compress";
  const result = spawnSync("powershell.exe", ["-NoProfile", "-Command", script], {
    encoding: "utf8",
    timeout: 15_000,
    windowsHide: true
  });
  if (result.status !== 0 || !result.stdout) return null;
  let rows;
  try {
    rows = JSON.parse(result.stdout);
  } catch {
    return null;
  }
  if (!Array.isArray(rows)) rows = [rows];
  const byParent = new Map();
  for (const row of rows) {
    row.ProcessId = Number(row.ProcessId);
    row.ParentProcessId = Number(row.ParentProcessId);
    row.WorkingSetSize = Number(row.WorkingSetSize) || 0;
    row.PrivatePageCount = Number(row.PrivatePageCount) || 0;
    const key = row.ParentProcessId;
    if (!byParent.has(key)) byParent.set(key, []);
    byParent.get(key).push(row);
  }
  const seen = new Set();
  const queue = [Number(rootPid)];
  const tree = [];
  while (queue.length > 0) {
    const pid = queue.shift();
    if (seen.has(pid)) continue;
    seen.add(pid);
    for (const child of byParent.get(pid) ?? []) {
      tree.push(child);
      queue.push(child.ProcessId);
    }
  }
  const byName = {};
  for (const row of tree) {
    const key = row.Name.toLowerCase();
    byName[key] = (byName[key] ?? 0) + row.WorkingSetSize;
  }
  return {
    processCount: tree.length,
    workingSetMB: tree.reduce((sum, row) => sum + row.WorkingSetSize, 0) / 1048576,
    privateMB: tree.reduce((sum, row) => sum + row.PrivatePageCount, 0) / 1048576,
    byNameMB: Object.fromEntries(
      Object.entries(byName).map(([name, bytes]) => [name, round(bytes / 1048576)])
    )
  };
}

async function runOnce(shell, profileDir, environment, freshProfile) {
  if (freshProfile) {
    rmSync(profileDir, { recursive: true, force: true, maxRetries: 3 });
  }
  mkdirSync(profileDir, { recursive: true });
  const backendPort = await freePort();
  const cdpPort = await freePort();
  const exe = shell === "electron" ? ELECTRON_EXE : TAURI_EXE;
  const args =
    shell === "electron"
      ? [
          "--local",
          `--user-data-dir=${profileDir}`,
          `--remote-debugging-port=${cdpPort}`,
          "--remote-allow-origins=*"
        ]
      : ["--local", `--user-data-dir=${profileDir}`];
  const env =
    shell === "electron"
      ? baseEnv({ MMOCHECK_PORT: String(backendPort) })
      : baseEnv({
          MMOCHECK_PORT: String(backendPort),
          WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${cdpPort} --remote-allow-origins=*`
        });

  const startedAt = performance.now();
  const proc = spawn(exe, args, { env, stdio: "ignore" });
  let exited = false;
  let exitAt = null;
  proc.once("exit", () => {
    exited = true;
    exitAt = performance.now();
  });
  const cdp = { current: null };
  const timings = {};

  const cleanup = () => {
    try {
      cdp.current?.close();
    } catch {}
    if (!exited) {
      killTree(proc.pid);
    }
  };

  try {
    timings.healthMs = await waitForHealth(backendPort, proc, startedAt);

    let target = null;
    const targetDeadline = Date.now() + READY_TIMEOUT_MS;
    while (Date.now() < targetDeadline) {
      if (exited) throw new Error(`shell exited before CDP target (${proc.exitCode})`);
      target = await getPageTarget(cdpPort, backendPort);
      if (target) break;
      await sleep(25);
    }
    if (!target) throw new Error("CDP page target timeout");
    timings.targetMs = performance.now() - startedAt;

    // Connecting may race a navigation; retry on close/error.
    let readyState = null;
    const readyDeadline = Date.now() + READY_TIMEOUT_MS;
    while (Date.now() < readyDeadline) {
      if (exited) throw new Error(`shell exited before page ready (${proc.exitCode})`);
      try {
        if (!cdp.current || cdp.current.closed) {
          const fresh = await getPageTarget(cdpPort, backendPort);
          if (!fresh) {
            await sleep(50);
            continue;
          }
          const candidate = new CDP(fresh.webSocketDebuggerUrl);
          await candidate.connect();
          cdp.current = candidate;
        }
        const state = await evalValue(
          cdp.current,
          "(() => ({ href: location.href, ready: document.readyState, root: document.querySelector('#root')?.childElementCount ?? -1, bridge: typeof window.chipDesktop }))()"
        );
        if (state && state.ready === "complete" && state.root > 0) {
          readyState = state;
          break;
        }
      } catch {
        // context destroyed by navigation, or the socket dropped; reconnect
        try {
          cdp.current?.close();
        } catch {}
        cdp.current = null;
      }
      await sleep(25);
    }
    if (!readyState) throw new Error("page ready timeout");
    timings.domMs = performance.now() - startedAt;

    if (readyState.bridge !== "object") throw new Error("window.chipDesktop missing in local mode");
    let info = null;
    const bridgeDeadline = Date.now() + READY_TIMEOUT_MS;
    while (Date.now() < bridgeDeadline) {
      if (exited) throw new Error(`shell exited before bridge answered (${proc.exitCode})`);
      try {
        info = await evalValue(cdp.current, "window.chipDesktop.info()", true);
        if (info && typeof info.backendUrl === "string") break;
      } catch {
        info = null;
      }
      if (!info) await sleep(25);
    }
    if (!info) throw new Error("window.chipDesktop.info() timeout");
    timings.bridgeMs = performance.now() - startedAt;
    const page = {
      url: readyState.href,
      info,
      loginText: await evalValue(
        cdp.current,
        "document.body.innerText.slice(0, 120)"
      )
    };

    // Idle footprint once the window has settled.
    await sleep(IDLE_SETTLE_MS);
    const memory = sampleTreeMemory(proc.pid);

    // Bridge round-trip latency (CDP overhead included on both sides).
    const ipcSamples = [];
    for (let i = 0; i < IPC_SAMPLES; i += 1) {
      const t0 = performance.now();
      await evalValue(cdp.current, "window.chipDesktop.info()", true);
      ipcSamples.push(performance.now() - t0);
    }

    const closeStart = performance.now();
    try {
      await evalValue(cdp.current, 'window.chipDesktop.window("close"); true');
    } catch {
      // the socket can drop as the shell exits
    }
    const closeDeadline = Date.now() + CLOSE_TIMEOUT_MS;
    while (!exited && Date.now() < closeDeadline) await sleep(25);
    let forced = false;
    if (!exited) {
      forced = true;
      killTree(proc.pid);
      const killDeadline = Date.now() + 5000;
      while (!exited && Date.now() < killDeadline) await sleep(25);
    }
    timings.closeMs = (exited ? exitAt : performance.now()) - closeStart;
    timings.forcedKill = forced;

    let backendStoppedMs = null;
    const stopDeadline = Date.now() + 5000;
    while (Date.now() < stopDeadline) {
      if (!(await readHealth(backendPort, 250))) {
        backendStoppedMs = performance.now() - closeStart;
        break;
      }
      await sleep(50);
    }

    return {
      shell,
      profile: environment,
      ok: true,
      timings,
      memory,
      ipcLatencyMs: {
        median: round(median(ipcSamples), 2),
        p95: round(percentile(ipcSamples, 95), 2),
        max: round(Math.max(...ipcSamples), 2)
      },
      backendStoppedMs: round(backendStoppedMs),
      page
    };
  } catch (error) {
    return {
      shell,
      profile: environment,
      ok: false,
      error: String(error),
      timings
    };
  } finally {
    cleanup();
    await sleep(500);
  }
}

const samples = {
  electron: { cold: [], warm: [] },
  tauri: { cold: [], warm: [] }
};

for (let i = 0; i < RUNS; i += 1) {
  for (const shell of ["electron", "tauri"]) {
    const profileDir = path.join(OUT_DIR, "profiles", `${shell}-${i}`);
    rmSync(profileDir, { recursive: true, force: true, maxRetries: 5 });
    process.stdout.write(`[bench] ${shell} run ${i + 1}/${RUNS} cold... `);
    const cold = await runOnce(shell, profileDir, "cold", true);
    samples[shell].cold.push(cold);
    console.log(cold.ok ? `health ${cold.timings.healthMs.toFixed(0)}ms dom ${cold.timings.domMs.toFixed(0)}ms bridge ${cold.timings.bridgeMs.toFixed(0)}ms` : `FAILED ${cold.error}`);
    process.stdout.write(`[bench] ${shell} run ${i + 1}/${RUNS} warm... `);
    const warm = await runOnce(shell, profileDir, "warm", false);
    samples[shell].warm.push(warm);
    console.log(warm.ok ? `health ${warm.timings.healthMs.toFixed(0)}ms dom ${warm.timings.domMs.toFixed(0)}ms bridge ${warm.timings.bridgeMs.toFixed(0)}ms` : `FAILED ${warm.error}`);
    rmSync(profileDir, { recursive: true, force: true, maxRetries: 5 });
  }
}

function summarize(rows) {
  const ok = rows.filter((row) => row.ok);
  const values = (pick) => ok.map(pick).filter((value) => typeof value === "number");
  const stat = (pick) => {
    const list = values(pick);
    return {
      median: round(median(list)),
      min: round(list.length ? Math.min(...list) : null),
      max: round(list.length ? Math.max(...list) : null)
    };
  };
  return {
    total: rows.length,
    ok: ok.length,
    failed: rows.length - ok.length,
    healthMs: stat((row) => row.timings.healthMs),
    domMs: stat((row) => row.timings.domMs),
    bridgeMs: stat((row) => row.timings.bridgeMs),
    ipcMedianMs: stat((row) => row.ipcLatencyMs.median),
    idleWorkingSetMB: stat((row) => row.memory?.workingSetMB),
    idlePrivateMB: stat((row) => row.memory?.privateMB),
    processCount: stat((row) => row.memory?.processCount),
    closeMs: stat((row) => row.timings.closeMs),
    forcedKills: ok.filter((row) => row.timings.forcedKill).length
  };
}

const summary = {
  electron: { cold: summarize(samples.electron.cold), warm: summarize(samples.electron.warm) },
  tauri: { cold: summarize(samples.tauri.cold), warm: summarize(samples.tauri.warm) }
};

const result = {
  tag: TAG,
  generatedAt: new Date().toISOString(),
  host: {
    platform: process.platform,
    arch: process.arch,
    node: process.version,
    release: (await import("node:os")).release(),
    cpus: (await import("node:os")).cpus().length,
    totalMemGB: round((await import("node:os")).totalmem() / 1073741824, 1)
  },
  config: {
    runs: RUNS,
    electronExe: ELECTRON_EXE,
    tauriExe: TAURI_EXE,
    idleSettleMs: IDLE_SETTLE_MS,
    ipcSamples: IPC_SAMPLES
  },
  summary,
  samples
};

writeFileSync(path.join(OUT_DIR, "results.json"), JSON.stringify(result, null, 2));
console.log("\n[bench] summary (medians, ms / MB)");
for (const shell of ["electron", "tauri"]) {
  for (const phase of ["cold", "warm"]) {
    const s = summary[shell][phase];
    console.log(
      `${shell.padEnd(8)} ${phase.padEnd(4)} ok=${s.ok}/${s.total}  health=${s.healthMs.median}  dom=${s.domMs.median}  bridge=${s.bridgeMs.median}  ipc=${s.ipcMedianMs.median}  idleWS=${s.idleWorkingSetMB.median}  idlePriv=${s.idlePrivateMB.median}  procs=${s.processCount.median}  close=${s.closeMs.median}  forced=${s.forcedKills}`
    );
  }
}
console.log(`[bench] wrote ${path.join(OUT_DIR, "results.json")}`);
