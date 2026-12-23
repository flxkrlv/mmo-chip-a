// Minimal Chrome DevTools Protocol driver for the Gate 3.0 benchmark harness.
// No npm dependencies: Node 24's global WebSocket + fetch, Edge/Chrome headless.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import net from "node:net";
import path from "node:path";

const BROWSER_CANDIDATES = [
  process.env.BENCH_BROWSER,
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
].filter(Boolean);

export const BROWSER_PATH = BROWSER_CANDIDATES.find((p) => existsSync(p)) ?? null;

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const port = server.address().port;
      server.close(() => resolve(port));
    });
  });
}

export class CDP {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
    this.closed = false;
  }

  async connect() {
    if (typeof WebSocket === "undefined") {
      throw new Error("Global WebSocket is unavailable; Node 22+ is required.");
    }
    this.ws = new WebSocket(this.wsUrl);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("CDP websocket open timeout")), 15000);
      this.ws.addEventListener("open", () => {
        clearTimeout(timer);
        resolve();
      });
      this.ws.addEventListener("error", (event) => {
        clearTimeout(timer);
        reject(new Error(`CDP websocket error: ${event.message ?? "unknown"}`));
      });
    });
    this.ws.addEventListener("message", (event) => {
      let msg;
      try {
        msg = JSON.parse(typeof event.data === "string" ? event.data : String(event.data));
      } catch {
        return;
      }
      if (msg.id) {
        const waiter = this.pending.get(msg.id);
        if (!waiter) return;
        this.pending.delete(msg.id);
        clearTimeout(waiter.timer);
        if (msg.error) waiter.reject(new Error(`${waiter.method}: ${msg.error.message}`));
        else waiter.resolve(msg.result);
        return;
      }
      if (msg.method) {
        const handlers = this.listeners.get(msg.method);
        if (handlers) {
          for (const handler of handlers) {
            try {
              handler(msg.params);
            } catch (error) {
              console.error(`[cdp] listener error (${msg.method})`, error);
            }
          }
        }
      }
    });
    this.ws.addEventListener("close", () => {
      this.closed = true;
      for (const waiter of this.pending.values()) {
        clearTimeout(waiter.timer);
        waiter.reject(new Error(`CDP closed while waiting for ${waiter.method}`));
      }
      this.pending.clear();
    });
  }

  on(method, handler) {
    const list = this.listeners.get(method) ?? [];
    list.push(handler);
    this.listeners.set(method, list);
    return () => {
      const cur = this.listeners.get(method);
      if (!cur) return;
      const index = cur.indexOf(handler);
      if (index >= 0) cur.splice(index, 1);
    };
  }

  send(method, params = {}, { timeoutMs = 60000 } = {}) {
    if (this.closed) return Promise.reject(new Error(`CDP closed; cannot send ${method}`));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${method}: CDP timeout after ${timeoutMs}ms`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer, method });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  close() {
    try {
      this.ws?.close();
    } catch {
      // already gone
    }
  }
}

/** Kill a process and its descendants (Windows) or just the process elsewhere. */
export function killTree(pid) {
  if (!pid) return;
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], {
      stdio: "ignore",
      windowsHide: true
    });
  } else {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // already dead
    }
  }
}

/**
 * Launch one headless browser instance and attach to its first page target.
 * `close()` asks the Browser domain to shut down gracefully first so disk
 * cache + localStorage flush; that matters for the warm-start measurement.
 */
export async function launchBrowser({
  profile,
  width = 1440,
  height = 900,
  extraArgs = [],
  browserPath = BROWSER_PATH
} = {}) {
  if (!browserPath) throw new Error("No Edge/Chrome executable found; set BENCH_BROWSER");
  mkdirSync(profile, { recursive: true });
  const port = await freePort();
  const args = [
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    "--headless=new",
    "--disable-gpu",
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-features=msEdgeFirstRunExperience,Translate,msEdgeSidebarV2",
    "--disable-background-timer-throttling",
    "--disable-backgrounding-occluded-windows",
    "--disable-renderer-backgrounding",
    "--disable-extensions",
    "--disable-sync",
    "--disable-component-update",
    "--metrics-recording-only",
    "--hide-scrollbars",
    `--window-size=${width},${height}`,
    "about:blank",
    ...extraArgs
  ];
  const proc = spawn(browserPath, args, { stdio: "ignore", windowsHide: true });
  proc.on("error", () => {});

  let version = null;
  for (let i = 0; i < 160; i += 1) {
    if (proc.exitCode !== null) throw new Error(`Browser exited early (${proc.exitCode})`);
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/version`);
      if (response.ok) {
        version = await response.json();
        break;
      }
    } catch {
      // not up yet
    }
    await sleep(100);
  }
  if (!version) {
    killTree(proc.pid);
    throw new Error("Browser CDP endpoint did not come up");
  }

  let target = null;
  for (let i = 0; i < 80; i += 1) {
    const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    target = list.find((entry) => entry.type === "page" && entry.webSocketDebuggerUrl);
    if (target) break;
    await sleep(100);
  }
  if (!target) {
    killTree(proc.pid);
    throw new Error("No page target exposed by browser");
  }

  const cdp = new CDP(target.webSocketDebuggerUrl);
  await cdp.connect();

  let closed = false;
  const browser = {
    proc,
    pid: proc.pid,
    port,
    cdp,
    version,
    async close() {
      if (closed) return;
      closed = true;
      let exited = false;
      const exitPromise = new Promise((resolve) => {
        proc.once("exit", () => {
          exited = true;
          resolve();
        });
      });
      try {
        await cdp.send("Browser.close", {}, { timeoutMs: 5000 });
      } catch {
        // connection dies with the browser; expected
      }
      await Promise.race([exitPromise, sleep(6000)]);
      if (!exited) {
        killTree(proc.pid);
        await Promise.race([exitPromise, sleep(2000)]);
      }
      cdp.close();
    }
  };
  return browser;
}

export class Page {
  constructor(browser, { width = 1440, height = 900 } = {}) {
    this.browser = browser;
    this.cdp = browser.cdp;
    this.width = width;
    this.height = height;
    this.network = new Map();
    this.requests = [];
    this.consoleLog = [];
    this.exceptions = [];
    this.loadEvents = 0;
    this._wired = false;
  }

  async init() {
    if (this._wired) return this;
    this._wired = true;
    const cdp = this.cdp;
    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");
    await cdp.send("Network.enable");
    await cdp.send("Log.enable");
    await cdp.send("Performance.enable");

    if (this.width && this.height) {
      await cdp.send("Emulation.setDeviceMetricsOverride", {
        width: this.width,
        height: this.height,
        deviceScaleFactor: 1,
        mobile: false
      });
    }

    cdp.on("Page.loadEventFired", () => {
      this.loadEvents += 1;
    });
    cdp.on("Network.requestWillBeSent", (params) => {
      const rec = {
        id: params.requestId,
        url: params.request.url,
        method: params.request.method,
        type: params.type ?? "Other",
        startTime: params.timestamp,
        status: null,
        mimeType: null,
        fromDiskCache: false,
        fromMemoryCache: false,
        fromServiceWorker: false,
        servedFromCache: false,
        encodedDataLength: 0,
        dataLength: 0,
        finished: false,
        failed: null,
        headers: {}
      };
      this.network.set(params.requestId, rec);
      this.requests.push(rec);
    });
    cdp.on("Network.requestServedFromCache", (params) => {
      const rec = this.network.get(params.requestId);
      if (rec) rec.servedFromCache = true;
    });
    cdp.on("Network.responseReceived", (params) => {
      const rec = this.network.get(params.requestId);
      if (!rec) return;
      const response = params.response;
      rec.status = response.status;
      rec.mimeType = response.mimeType;
      rec.fromDiskCache = Boolean(response.fromDiskCache);
      rec.fromMemoryCache = Boolean(response.fromMemoryCache);
      rec.fromServiceWorker = Boolean(response.fromServiceWorker);
      rec.responseTime = response.responseTime;
      const headers = response.headers ?? {};
      const pick = {};
      for (const key of [
        "cache-control",
        "etag",
        "last-modified",
        "content-type",
        "content-length",
        "content-encoding",
        "x-tile-cache",
        "x-tile-queue-ms",
        "x-tile-generation-ms",
        "server-timing"
      ]) {
        const found = Object.keys(headers).find((k) => k.toLowerCase() === key);
        if (found) pick[key] = headers[found];
      }
      rec.headers = pick;
    });
    cdp.on("Network.dataReceived", (params) => {
      const rec = this.network.get(params.requestId);
      if (rec) rec.dataLength += params.dataLength ?? 0;
    });
    cdp.on("Network.loadingFinished", (params) => {
      const rec = this.network.get(params.requestId);
      if (!rec) return;
      rec.finished = true;
      rec.encodedDataLength = params.encodedDataLength ?? rec.encodedDataLength;
      rec.endTime = params.timestamp;
    });
    cdp.on("Network.loadingFailed", (params) => {
      const rec = this.network.get(params.requestId);
      if (!rec) return;
      rec.failed = params.errorText ?? "failed";
      rec.endTime = params.timestamp;
      rec.finished = true;
    });
    cdp.on("Runtime.consoleAPICalled", (params) => {
      const text = (params.args ?? [])
        .map((arg) => {
          if (arg.value !== undefined) return String(arg.value);
          if (arg.description) return arg.description;
          return arg.type ?? "";
        })
        .join(" ");
      this.consoleLog.push({ type: params.type, text, ts: params.timestamp });
    });
    cdp.on("Runtime.exceptionThrown", (params) => {
      const details = params.exceptionDetails;
      this.exceptions.push({
        text: details.exception?.description ?? details.text ?? "exception",
        url: details.url,
        line: details.lineNumber
      });
    });
    cdp.on("Log.entryAdded", (params) => {
      const entry = params.entry;
      this.consoleLog.push({
        type: entry.level,
        text: entry.text + (entry.url ? ` (${entry.url}:${entry.lineNumber ?? 0})` : ""),
        ts: entry.timestamp
      });
    });
    return this;
  }

  clearNodeLogs() {
    this.requests = [];
    this.network.clear();
    this.consoleLog = [];
    this.exceptions = [];
  }

  async addInitScript(source) {
    return this.cdp.send("Page.addScriptToEvaluateOnNewDocument", { source });
  }

  async navigate(url, { timeoutMs = 60000, waitForLoad = true } = {}) {
    let loaded;
    if (waitForLoad) {
      loaded = this.waitForEvent("Page.loadEventFired", timeoutMs);
    }
    const result = await this.cdp.send("Page.navigate", { url });
    if (result.errorText) throw new Error(`navigate ${url}: ${result.errorText}`);
    if (waitForLoad) await loaded;
    return result;
  }

  waitForEvent(method, timeoutMs = 30000) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        off();
        reject(new Error(`timeout waiting for ${method}`));
      }, timeoutMs);
      const off = this.cdp.on(method, (params) => {
        clearTimeout(timer);
        off();
        resolve(params);
      });
    });
  }

  async evaluate(expression, { awaitPromise = true, timeoutMs = 30000 } = {}) {
    const result = await this.cdp.send(
      "Runtime.evaluate",
      {
        expression,
        awaitPromise,
        returnByValue: true,
        userGesture: true
      },
      { timeoutMs }
    );
    if (result.exceptionDetails) {
      const desc =
        result.exceptionDetails.exception?.description ??
        result.exceptionDetails.text ??
        "evaluate failed";
      throw new Error(`evaluate: ${desc}`);
    }
    return result.result?.value;
  }

  async waitFor(expression, { timeoutMs = 30000, intervalMs = 100, label = expression } = {}) {
    const deadline = Date.now() + timeoutMs;
    let lastError = null;
    while (Date.now() < deadline) {
      try {
        const value = await this.evaluate(expression, { timeoutMs: Math.min(10000, timeoutMs) });
        if (value) return value;
      } catch (error) {
        lastError = error;
      }
      await sleep(intervalMs);
    }
    const suffix = lastError ? ` (last error: ${lastError.message})` : "";
    throw new Error(`waitFor timeout: ${label}${suffix}`);
  }

  async mouseMove(x, y, { buttons = 0, modifiers = 0 } = {}) {
    await this.cdp.send("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x,
      y,
      button: buttons ? "left" : "none",
      buttons,
      modifiers
    });
  }

  async click(x, y, { button = "left", clickCount = 1, modifiers = 0 } = {}) {
    await this.mouseMove(x, y, { modifiers });
    await this.cdp.send("Input.dispatchMouseEvent", {
      type: "mousePressed",
      x,
      y,
      button,
      buttons: buttonMask(button),
      clickCount,
      modifiers
    });
    await this.cdp.send("Input.dispatchMouseEvent", {
      type: "mouseReleased",
      x,
      y,
      button,
      buttons: 0,
      clickCount,
      modifiers
    });
  }

  async drag(x1, y1, x2, y2, { steps = 10, button = "left", modifiers = 0 } = {}) {
    await this.mouseMove(x1, y1, { modifiers });
    await this.cdp.send("Input.dispatchMouseEvent", {
      type: "mousePressed",
      x: x1,
      y: y1,
      button,
      buttons: buttonMask(button),
      clickCount: 1,
      modifiers
    });
    for (let i = 1; i <= steps; i += 1) {
      const t = i / steps;
      await this.cdp.send("Input.dispatchMouseEvent", {
        type: "mouseMoved",
        x: x1 + (x2 - x1) * t,
        y: y1 + (y2 - y1) * t,
        button,
        buttons: buttonMask(button),
        modifiers
      });
    }
    await this.cdp.send("Input.dispatchMouseEvent", {
      type: "mouseReleased",
      x: x2,
      y: y2,
      button,
      buttons: 0,
      clickCount: 1,
      modifiers
    });
  }

  async wheel(x, y, deltaY, { deltaX = 0, modifiers = 0 } = {}) {
    await this.cdp.send("Input.dispatchMouseEvent", {
      type: "mouseWheel",
      x,
      y,
      deltaX,
      deltaY,
      modifiers
    });
  }

  async key(key, { code, windowsVirtualKeyCode, text, modifiers = 0 } = {}) {
    const base = {
      key,
      code: code ?? key,
      windowsVirtualKeyCode: windowsVirtualKeyCode ?? keyCodeOf(key),
      nativeVirtualKeyCode: windowsVirtualKeyCode ?? keyCodeOf(key),
      modifiers
    };
    await this.cdp.send("Input.dispatchKeyEvent", {
      type: text ? "keyDown" : "rawKeyDown",
      ...base,
      text,
      unmodifiedText: text
    });
    if (text) {
      await this.cdp.send("Input.dispatchKeyEvent", { type: "char", ...base, text });
    }
    await this.cdp.send("Input.dispatchKeyEvent", { type: "keyUp", ...base });
  }

  async insertText(text) {
    await this.cdp.send("Input.insertText", { text });
  }

  async pressEnter() {
    await this.key("Enter", { code: "Enter", windowsVirtualKeyCode: 13, text: "\r" });
  }

  async pressKey(key, modifiers = 0) {
    await this.key(key, {
      code: key,
      windowsVirtualKeyCode: keyCodeOf(key),
      modifiers
    });
  }

  async screenshot(file) {
    const shot = await this.cdp.send("Page.captureScreenshot", { format: "png" });
    writeFileSync(file, Buffer.from(shot.data, "base64"));
  }

  /** Click the first element matching `selector` whose innerText matches `text`. */
  async clickByText(selector, text, { exact = false, nth = 0, timeoutMs = 15000 } = {}) {
    const point = await this.pointForText(selector, text, { exact, nth, timeoutMs });
    await this.click(point.x, point.y);
    return point;
  }

  async pointForText(selector, text, { exact = false, nth = 0, timeoutMs = 15000 } = {}) {
    const key = `${selector}\u0000${text}\u0000${exact ? "1" : "0"}\u0000${nth}`;
    const expression = `(() => {
      const sel = ${JSON.stringify(selector)};
      const text = ${JSON.stringify(text)};
      const exact = ${exact ? "true" : "false"};
      const nth = ${nth};
      const all = [...document.querySelectorAll(sel)];
      const matches = all.filter((el) => {
        const raw = (el.innerText || el.textContent || "").trim();
        return exact ? raw === text : raw.includes(text);
      });
      const el = matches[nth];
      if (!el) return null;
      el.scrollIntoView({ block: "center", inline: "center" });
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return null;
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2, text: (el.innerText || "").trim().slice(0, 80) };
    })()`;
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const point = await this.evaluate(expression);
      if (point) return point;
      await sleep(120);
    }
    throw new Error(`pointForText timeout: ${selector} text=${JSON.stringify(text)} nth=${nth}`);
  }

  /** Click an element matched by an arbitrary JS expression returning an element. */
  async clickByExpression(expression, { timeoutMs = 15000 } = {}) {
    const wrapper = `(() => {
      const el = (${expression});
      if (!el) return null;
      el.scrollIntoView({ block: "center", inline: "center" });
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return null;
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    })()`;
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const point = await this.evaluate(wrapper);
      if (point) {
        await this.click(point.x, point.y);
        return point;
      }
      await sleep(120);
    }
    throw new Error(`clickByExpression timeout: ${expression}`);
  }

  async boundingRect(expression) {
    return this.evaluate(`(() => {
      const el = (${expression});
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.left, y: r.top, width: r.width, height: r.height };
    })()`);
  }

  /** Wait until the DOM has painted `n` animation frames. */
  async settleFrames(n = 3, timeoutMs = 30000) {
    await this.evaluate(
      `new Promise((resolve) => {
        let left = ${Math.max(1, n)};
        const tick = () => { if (--left <= 0) resolve(true); else requestAnimationFrame(tick); };
        requestAnimationFrame(tick);
      })`,
      { timeoutMs }
    );
  }

  async beginScenario(name) {
    this.clearNodeLogs();
    await this.evaluate(`window.__bench && window.__bench.reset(${JSON.stringify(name)})`).catch(() => {});
  }

  async snapshotBench() {
    return this.evaluate(`(() => {
      if (!window.__bench) return null;
      return window.__bench.snapshot();
    })()`);
  }

  async performanceMetrics() {
    const result = await this.cdp.send("Performance.getMetrics");
    const out = {};
    for (const metric of result.metrics ?? []) out[metric.name] = metric.value;
    return out;
  }

  async heapUsage() {
    try {
      const result = await this.cdp.send("Runtime.getHeapUsage");
      return { usedSize: result.usedSize, totalSize: result.totalSize };
    } catch {
      return null;
    }
  }
}

function buttonMask(button) {
  if (button === "left") return 1;
  if (button === "right") return 2;
  if (button === "middle") return 4;
  return 0;
}

function keyCodeOf(key) {
  if (key.length === 1) return key.toUpperCase().charCodeAt(0);
  const table = {
    Enter: 13,
    Escape: 27,
    Tab: 9,
    Backspace: 8,
    Delete: 46,
    " ": 32,
    ArrowLeft: 37,
    ArrowUp: 38,
    ArrowRight: 39,
    ArrowDown: 40,
    Home: 36,
    End: 35,
    PageUp: 33,
    PageDown: 34
  };
  return table[key] ?? 0;
}
