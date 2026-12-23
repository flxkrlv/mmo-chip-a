// Injected with Page.addScriptToEvaluateOnNewDocument before any app script.
// All timestamps are performance.now() milliseconds; snapshot() rebases them
// against the scenario's reset() time.
(() => {
  if (window.__bench) return;

  const S = {
    t0: 0,
    label: "document",
    raf: [],
    longTasks: [],
    events: [],
    fetches: [],
    sockets: [],
    wsSent: [],
    marks: [],
    errors: [],
    draw: {
      drawImage: 0,
      fillRect: 0,
      fillText: 0,
      strokeText: 0,
      stroke: 0,
      save: 0
    }
  };

  // Continuous rAF monitor: measures the browser's real frame cadence,
  // independent of whether the renderer has pending work.
  const nativeRaf = window.requestAnimationFrame.bind(window);
  const monitor = (t) => {
    S.raf.push(t);
    nativeRaf(monitor);
  };
  nativeRaf(monitor);

  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        S.longTasks.push({ t: entry.startTime, dur: entry.duration, name: entry.name });
      }
    }).observe({ entryTypes: ["longtask"] });
  } catch {
    // longtask unsupported
  }

  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        S.events.push({
          t: entry.startTime,
          dur: entry.duration,
          name: entry.name,
          interactionId: entry.interactionId || 0
        });
      }
    }).observe({ type: "event", buffered: false, durationThreshold: 16 });
  } catch {
    // event timing unsupported
  }

  const origFetch = window.fetch.bind(window);
  window.fetch = function benchFetch(input, init) {
    const url =
      typeof input === "string"
        ? input
        : input && typeof input.url === "string"
          ? input.url
          : String(input);
    let method = "GET";
    if (init && init.method) method = String(init.method).toUpperCase();
    else if (input && typeof input === "object" && input.method) method = String(input.method).toUpperCase();
    let path = url;
    try {
      const parsed = new URL(url, location.href);
      path = parsed.pathname + parsed.search;
    } catch {
      // keep raw
    }
    const rec = {
      path,
      method,
      start: performance.now(),
      end: null,
      status: null,
      ok: null,
      error: null
    };
    S.fetches.push(rec);
    return origFetch(input, init).then(
      (response) => {
        rec.end = performance.now();
        rec.status = response.status;
        rec.ok = response.ok;
        return response;
      },
      (error) => {
        rec.end = performance.now();
        rec.error = String(error && error.message ? error.message : error);
        throw error;
      }
    );
  };

  if (typeof window.WebSocket === "function") {
    const NativeWebSocket = window.WebSocket;
    class BenchWebSocket extends NativeWebSocket {
      constructor(url, protocols) {
        super(url, protocols);
        let socketPath = String(url);
        try {
          const parsed = new URL(String(url), location.href);
          socketPath = parsed.pathname + parsed.search;
        } catch {
          // keep raw
        }
        const rec = {
          url: socketPath,
          open: null,
          close: null,
          messages: [],
          sent: []
        };
        S.sockets.push(rec);
        this.addEventListener("open", () => {
          rec.open = performance.now();
        });
        this.addEventListener("close", () => {
          rec.close = performance.now();
        });
        this.addEventListener("message", (event) => {
          let parsed = null;
          try {
            parsed = JSON.parse(event.data);
          } catch {
            // non-json frame
          }
          const message = {
            t: performance.now(),
            size: typeof event.data === "string" ? event.data.length : 0,
            type: parsed && parsed.type,
            dieId: parsed && parsed.dieId,
            rev: parsed && parsed.rev
          };
          rec.messages.push(message);
          S.wsSent.push(message);
        });
      }
      send(data) {
        let parsed = null;
        try {
          parsed = JSON.parse(typeof data === "string" ? data : "");
        } catch {
          // non-json frame
        }
        const message = {
          t: performance.now(),
          size: typeof data === "string" ? data.length : 0,
          type: parsed && parsed.type,
          dieId: parsed && parsed.dieId
        };
        for (const rec of S.sockets) {
          // best-effort association: the most recently opened socket
          if (rec === S.sockets[S.sockets.length - 1]) rec.sent.push(message);
        }
        S.wsSent.push(message);
        return super.send(data);
      }
    }
    window.WebSocket = BenchWebSocket;
  }

  if (typeof CanvasRenderingContext2D !== "undefined") {
    const proto = CanvasRenderingContext2D.prototype;
    for (const name of ["drawImage", "fillRect", "fillText", "strokeText", "stroke", "save"]) {
      const original = proto[name];
      if (typeof original !== "function") continue;
      proto[name] = function benchCanvasCall(...args) {
        S.draw[name] += 1;
        return original.apply(this, args);
      };
    }
  }

  window.addEventListener("error", (event) => {
    S.errors.push({
      t: performance.now(),
      message: String(event.message || event.error || "error")
    });
  });
  window.addEventListener("unhandledrejection", (event) => {
    S.errors.push({
      t: performance.now(),
      message: "unhandledrejection: " + String(event.reason && event.reason.message ? event.reason.message : event.reason)
    });
  });

  function frameStats(samples) {
    if (!samples || samples.length < 2) {
      return {
        count: samples ? samples.length : 0,
        spanMs: 0,
        fpsAvg: null,
        intervalMedianMs: null,
        intervalP95Ms: null,
        intervalP99Ms: null,
        maxGapMs: null,
        over32: 0,
        over50: 0,
        over100: 0
      };
    }
    const deltas = [];
    for (let i = 1; i < samples.length; i += 1) deltas.push(samples[i] - samples[i - 1]);
    const sorted = deltas.slice().sort((a, b) => a - b);
    const sum = deltas.reduce((acc, value) => acc + value, 0);
    const q = (p) => sorted[Math.min(sorted.length - 1, Math.floor(p * (sorted.length - 1)))];
    const round = (value, digits = 2) => Number(value.toFixed(digits));
    return {
      count: samples.length,
      spanMs: round(samples[samples.length - 1] - samples[0], 1),
      fpsAvg: sum > 0 ? round((1000 * (samples.length - 1)) / sum, 1) : null,
      intervalMedianMs: round(q(0.5)),
      intervalP95Ms: round(q(0.95)),
      intervalP99Ms: round(q(0.99)),
      maxGapMs: round(sorted[sorted.length - 1]),
      over32: deltas.filter((value) => value > 32).length,
      over50: deltas.filter((value) => value > 50).length,
      over100: deltas.filter((value) => value > 100).length
    };
  }

  S.reset = function reset(name) {
    S.t0 = performance.now();
    S.label = name || "scenario";
    S.raf = [];
    S.longTasks = [];
    S.events = [];
    S.fetches = [];
    // Sockets stay attached to the document; snapshot() filters by t0.
    S.wsSent = [];
    S.marks = [];
    S.errors = [];
    for (const key of Object.keys(S.draw)) S.draw[key] = 0;
    return true;
  };

  S.mark = function mark(name) {
    S.marks.push({ name, t: performance.now() });
    return performance.now();
  };

  S.snapshot = function snapshot() {
    const t0 = S.t0;
    const rel = (t) => Number((t - t0).toFixed(2));
    const raf = S.raf.filter((t) => t >= t0);
    return {
      label: S.label,
      now: rel(performance.now()),
      durationMs: Number((performance.now() - t0).toFixed(1)),
      frames: frameStats(raf),
      longTasks: S.longTasks
        .filter((entry) => entry.t >= t0)
        .map((entry) => ({ t: rel(entry.t), dur: Number(entry.dur.toFixed(1)) })),
      events: S.events
        .filter((entry) => entry.t >= t0)
        .map((entry) => ({
          t: rel(entry.t),
          dur: Number(entry.dur.toFixed(1)),
          name: entry.name,
          interactionId: entry.interactionId
        })),
      fetches: S.fetches
        .filter((entry) => entry.start >= t0)
        .map((entry) => ({
          path: entry.path,
          method: entry.method,
          start: rel(entry.start),
          end: entry.end == null ? null : rel(entry.end),
          ms: entry.end == null ? null : Number((entry.end - entry.start).toFixed(1)),
          status: entry.status,
          ok: entry.ok,
          error: entry.error
        })),
      sockets: S.sockets.map((socket) => ({
        url: socket.url,
        open: socket.open == null ? null : rel(socket.open),
        close: socket.close == null ? null : rel(socket.close),
        messages: socket.messages
          .filter((message) => message.t >= t0)
          .map((message) => ({
            t: rel(message.t),
            type: message.type,
            dieId: message.dieId,
            rev: message.rev
          })),
        sent: socket.sent
          .filter((message) => message.t >= t0)
          .map((message) => ({
            t: rel(message.t),
            type: message.type,
            dieId: message.dieId
          }))
      })),
      wsSent: S.wsSent
        .filter((message) => message.t >= t0)
        .map((message) => ({
          t: rel(message.t),
          type: message.type,
          dieId: message.dieId
        })),
      marks: S.marks
        .filter((mark) => mark.t >= t0)
        .map((mark) => ({ name: mark.name, t: rel(mark.t) })),
      draw: { ...S.draw },
      errors: S.errors
        .filter((entry) => entry.t >= t0)
        .map((entry) => ({ t: rel(entry.t), message: entry.message }))
    };
  };

  window.__bench = S;
})();
