/*
 * Injected before any page script (local, serve and dev modes only).
 * Exposes the same window.chipDesktop contract the Electron preload provided:
 * platform, frameless, isDesktop, info(), window(action), onState(listener).
 *
 * Tauri's WebView2 does not honour -webkit-app-region, so this script also
 * turns mousedown on the titlebar host (the host element itself or its empty
 * flex-grow spacer child, never the controls) and the login-page drag strip
 * into desktop_drag, and a titlebar double-click into toggle-maximize.
 */
(function () {
  "use strict";
  if (window.__chipDesktopBridgeInstalled) return;
  window.__chipDesktopBridgeInstalled = true;

  var listeners = [];

  function invoke(cmd, args) {
    var internals = window.__TAURI_INTERNALS__;
    if (!internals || typeof internals.invoke !== "function") {
      return Promise.reject(new Error("desktop bridge unavailable"));
    }
    return internals.invoke(cmd, args);
  }

  // Rust evals this on maximize/unmaximize and after every page load.
  window.__chipDesktopEmitState = function (state) {
    var payload = { maximized: !!(state && state.maximized) };
    var copy = listeners.slice();
    for (var i = 0; i < copy.length; i++) {
      try {
        copy[i](payload);
      } catch (_error) {
        // A listener failure must never break the shell's push loop.
      }
    }
  };

  var bridge = {
    platform: "__PLATFORM__",
    frameless: true,
    isDesktop: true,
    info: function () {
      return invoke("desktop_info", {});
    },
    window: function (action) {
      if (action !== "minimize" && action !== "toggle-maximize" && action !== "close") return;
      invoke("desktop_window", { action: action }).catch(function () {});
    },
    sidecarStatus: function () {
      return invoke("desktop_sidecar_status", {});
    },
    sidecarInstall: function () {
      return invoke("desktop_sidecar_install", {});
    },
    onState: function (listener) {
      if (typeof listener !== "function") return function () {};
      listeners.push(listener);
      return function () {
        var index = listeners.indexOf(listener);
        if (index !== -1) listeners.splice(index, 1);
      };
    }
  };

  try {
    Object.defineProperty(window, "chipDesktop", {
      value: bridge,
      configurable: false,
      enumerable: true,
      writable: false
    });
  } catch (_error) {
    window.chipDesktop = bridge;
  }

  function dragZone(target) {
    if (!target || target.nodeType !== 1) return false;
    if (target.closest(".desktop-window-controls")) return false;
    if (target.classList.contains("desktop-page-chrome-strip")) return true;
    var host = target.closest(".titlebar-host");
    if (!host) return false;
    if (target === host) return true;
    // TopBar's flex:1 spacer is an empty child with flex-grow > 0; tabs,
    // menus and brand mark are not drag zones (mirrors Electron's no-drag).
    if (
      target.parentElement === host &&
      target.childElementCount === 0 &&
      !(target.textContent || "").trim()
    ) {
      var grow = window.getComputedStyle(target).flexGrow;
      if (grow && Number(grow) > 0) return true;
    }
    return false;
  }

  document.addEventListener(
    "mousedown",
    function (event) {
      if (event.button !== 0) return;
      if (!dragZone(event.target)) return;
      if (event.detail === 2) {
        event.preventDefault();
        invoke("desktop_window", { action: "toggle-maximize" }).catch(function () {});
        return;
      }
      if (event.detail > 1) return;
      event.preventDefault();
      invoke("desktop_drag", {}).catch(function () {});
    },
    true
  );
})();
