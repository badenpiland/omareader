// SPDX-License-Identifier: MIT
import { disable, enable, setFetchMethod } from "darkreader";
import { readableInvert, readablePoles, repairFixColors } from "./contrast.js";
import { spreadsHues } from "./spread-sites.js";
import { DARK_READER_PROXY_ATTRIBUTE, extensionProxyInjected } from "./dark-reader.js";
import { THEME_RESOURCE } from "./theme-fetch.js";

// Dark Reader replaces sendMessage and drops its return value, so the
// stylesheet fetch uses its own port. The page cannot read another host.
setFetchMethod((url) => new Promise((resolve, reject) => {
  let port;
  try {
    port = chrome.runtime.connect({ name: THEME_RESOURCE });
  } catch (error) {
    reject(new Error("Could not fetch a theme resource", { cause: error }));
    return;
  }
  let settled = false;
  const finish = (callback) => {
    if (settled) {
      return;
    }
    settled = true;
    callback();
    try {
      port.disconnect();
    } catch {
      // The port is already closed.
    }
  };
  port.onMessage.addListener((message) => {
    finish(() => {
      if (!message || typeof message.text !== "string") {
        reject(new Error(message?.error || "Could not fetch a theme resource"));
        return;
      }
      resolve(new Response(message.text, {
        status: 200,
        headers: { "content-type": message.contentType || "text/css" },
      }));
    });
  });
  port.onDisconnect.addListener(() => {
    finish(() => reject(new Error("Could not fetch a theme resource")));
  });
  port.postMessage({ url: String(url) });
}));

let lastKey = "";
let earlySealed = false;
let polesKey = "";
let polesValue = null;

function polesFor(palette) {
  const background = palette?.background;
  const foreground = palette?.foreground;
  const key = `${background}\0${foreground}`;
  if (polesValue && key === polesKey) {
    return polesValue;
  }
  polesKey = key;
  polesValue = readablePoles(background, foreground);
  return polesValue;
}

function themeFrom(palette) {
  const poles = polesFor(palette);
  const light = palette.mode === "light";
  return {
    mode: light ? 0 : 1,
    brightness: 100,
    contrast: 100,
    grayscale: 0,
    sepia: 0,
    darkSchemeBackgroundColor: poles.background,
    darkSchemeTextColor: poles.foreground,
    lightSchemeBackgroundColor: poles.background,
    lightSchemeTextColor: poles.foreground,
    selectionColor: palette.selection || "auto",
    styleSystemControls: true,
    // The theme's named colors. The build hands them to tint.js (see addThemeHues).
    omareaderHues: (palette.hues || []).map((hex) => hex.slice(1)).join(","),
    // Calendars and the like keep their colors apart (see spread-sites.js).
    omareaderHueMode: spreadsHues(location.href) ? "spread" : "",
  };
}

function themedFix(palette, fix) {
  if (!fix || typeof fix !== "object") {
    return fix;
  }
  const poles = polesFor(palette);
  const css = typeof fix.css === "string"
    ? repairFixColors(fix.css, poles.background, poles.foreground)
    : fix.css;
  const invert = readableInvert(fix.invert, palette?.mode);
  if (css === fix.css && invert === fix.invert) {
    return fix;
  }
  return { ...fix, css, invert };
}

function pausedHere(state) {
  const host = location.hostname.toLowerCase().replace(/\.$/, "");
  return Boolean(host && state?.pausedSites?.includes(host));
}

function apply(state) {
  const palette = state?.palette;
  const active = Boolean(
    state &&
      state.enabled !== false &&
      !pausedHere(state) &&
      palette?.background &&
      palette?.foreground,
  );
  // siteFix is this page's Dark Reader corrections. A later download has to
  // change this key so the engine repaints with the new list.
  const hasFix = Boolean(state && Object.prototype.hasOwnProperty.call(state, "siteFix"));
  const fix = hasFix && state.siteFix && typeof state.siteFix === "object" ? themedFix(palette, state.siteFix) : null;
  // The hue mode follows the address, so moving from mail to calendar in a
  // one-page app repaints too.
  const next = active ? JSON.stringify([palette, hasFix ? fix : null, spreadsHues(location.href)]) : "";
  if (state?.enabled === false || pausedHere(state)) {
    sealEarly();
  }
  if (next === lastKey) {
    return;
  }
  // A color-only change takes Dark Reader's short path and leaves the old
  // background paint in place. Clearing the engine forces a full repaint.
  if (lastKey) {
    disable();
  }
  lastKey = next;
  if (active) {
    enable(themeFrom(palette), fix || undefined);
    sealEarly();
  }
}

function sealEarly() {
  earlySealed = true;
  document.documentElement?.removeAttribute("data-omareader-early");
}

function cssHex(value) {
  return /^#[0-9a-fA-F]{6}$/.test(String(value || "")) ? value : "";
}

async function paintEarly() {
  try {
    const stored = await chrome.storage.session.get("palette");
    const palette = stored?.palette;
    const background = cssHex(palette?.background);
    const foreground = cssHex(palette?.foreground);
    if (earlySealed || !background || !foreground || !document.documentElement) {
      return;
    }
    const root = document.documentElement;
    root.style.setProperty("--omareader-bg", background);
    root.style.setProperty("--omareader-fg", foreground);
    root.setAttribute("data-omareader-early", "");
  } catch {
    // Session storage can be closed off. The port still applies the theme.
  }
}

let retryMs = 300;
const MAX_RETRY_MS = 5000;

function contextAlive() {
  try {
    return Boolean(chrome.runtime?.id);
  } catch {
    return false;
  }
}

// An update or reload leaves this script in the page with a dead extension
// context. Stop retrying, and drop the theme paint if Dark Reader still can.
function leaveOrphaned() {
  try {
    disable();
  } catch {
    // The page keeps whatever paint is already there.
  }
}

function retry() {
  if (!contextAlive()) {
    leaveOrphaned();
    return;
  }
  setTimeout(connect, retryMs);
  retryMs = Math.min(retryMs * 2, MAX_RETRY_MS);
}

function watchDarkReaderExtension(port) {
  let reported = false;
  let observer = null;
  const report = () => {
    if (reported || !extensionProxyInjected(document.documentElement)) {
      return;
    }
    reported = true;
    observer?.disconnect();
    try {
      port.postMessage({ type: "darkReaderExtension" });
    } catch {
      reported = false;
    }
  };
  const root = document.documentElement;
  if (root) {
    observer = new MutationObserver(report);
    observer.observe(root, {
      attributes: true,
      attributeFilter: [DARK_READER_PROXY_ATTRIBUTE],
    });
  }
  port.onDisconnect.addListener(() => observer?.disconnect());
  report();
}

function connect() {
  if (!contextAlive()) {
    leaveOrphaned();
    return;
  }
  let port;
  try {
    port = chrome.runtime.connect({ name: "client" });
  } catch (error) {
    if (/context invalidated/i.test(String(error?.message))) {
      leaveOrphaned();
      return;
    }
    retry();
    return;
  }
  watchDarkReaderExtension(port);
  port.onMessage.addListener((state) => {
    retryMs = 300;
    apply(state);
  });
  let lastHref = location.href;
  const syncHref = () => {
    if (location.href === lastHref) {
      return;
    }
    lastHref = location.href;
    try {
      port.postMessage({ type: "getState", url: lastHref });
    } catch {
      // The worker will push state when it reconnects.
    }
  };
  window.addEventListener("popstate", syncHref);
  window.navigation?.addEventListener?.("navigatesuccess", syncHref);
  port.onDisconnect.addListener(() => {
    window.removeEventListener("popstate", syncHref);
    window.navigation?.removeEventListener?.("navigatesuccess", syncHref);
    void chrome.runtime.lastError;
    retry();
  });
  try {
    port.postMessage({ type: "getState", url: lastHref });
  } catch {
    // The worker will push state when it reconnects.
  }
}

paintEarly();
connect();
