// SPDX-License-Identifier: MIT
import {
  acceptOmareaderFixes,
  acceptSiteFixes,
  FIXES_CLEANUP_VERSION,
  fixesAutoUpdateEnabled,
  fixesFor,
  fixesFromOtherVersion,
  sanitizeFetchedFixes,
  SITE_FIXES_URL,
  storedFixesCurrent,
  trustedFixesUrl,
} from "./site-fixes.js";
import { RECONNECT_MIN_MS, nextDelay } from "./reconnect-delay.js";
import { decideDarkReaderPrompt } from "./dark-reader.js";
import { fromExtensionPage } from "./extension-page.js";
import { readThemeResource, THEME_RESOURCE } from "./theme-fetch.js";
import { hostFailureText, paletteFromHost } from "./host-message.js";
import { COMMAND_BADGE_MS, hostFromUrl, normalizeHost, runReaderCommand } from "./commands.js";
import { fontFacesFromHost, fontFromHost } from "./font.js";
import {
  MAX_RELEASES_BYTES,
  newerRelease,
  restoreUpdate,
  RELEASES_URL,
  trustedReleasesUrl,
} from "./update-notice.js";

const HOST = "com.bhp.omareader";
const EXTENSION_ORIGIN = chrome.runtime.getURL("");
const DARK_READER_ID = "eimadpbcbfnmbkopoojfekhnkhdbieeh";
const DAY_MS = 24 * 60 * 60 * 1000;
const RETRY_MS = 6 * 60 * 60 * 1000;
// The daily alarm fires 24 hours after the last one, but the last download
// finished a moment after that alarm, so exactly 24 hours later it was not
// yet due and waited another day. Counting a download as due an hour early
// keeps the checks daily.
const DUE_MS = DAY_MS - 60 * 60 * 1000;
const EXTENSION_VERSION = chrome.runtime.getManifest().version;

const clients = new Set();
const pageUrls = new WeakMap();
let nativePort = null;
let palette = null;
let enabled = true;
let pausedSites = [];
let font = "";
let fontFaces = [];
let hostError = "";
let reconnectTimer = null;
let reconnectDelay = RECONNECT_MIN_MS;
let darkReaderPrompt = false;
let darkReaderKnown = false;
let sites = null;
let customSites = [];
let fixesText = "";
let siteFixesAutoUpdate = true;
let refreshTask = null;
let updateVersion = "";
let updateChecked = false;
let updateTask = null;

function snapshot() {
  return {
    type: "state",
    enabled,
    pausedSites,
    palette,
    font,
    fontFaces,
    hostError,
    darkReaderPrompt,
    darkReaderKnown,
    siteFixesAutoUpdate,
    updateVersion,
    updateChecked,
  };
}

globalThis.omareaderSnapshot = snapshot;

function pageUrl(port) {
  return pageUrls.get(port) || port.sender?.url || "";
}

function messageFor(port) {
  const message = snapshot();
  const url = pageUrl(port);
  if (port.sender?.tab && sites && url) {
    message.siteFix = fixesFor(url, sites, customSites);
  }
  return message;
}

function postTo(port) {
  try {
    port.postMessage(messageFor(port));
  } catch {
    clients.delete(port);
  }
}

function broadcast() {
  for (const port of clients) {
    postTo(port);
  }
}

function applyFixesText(text) {
  const next = acceptSiteFixes(text);
  const changed = text !== fixesText;
  sites = next;
  fixesText = text;
  return changed;
}

function fixesDue(stored, now) {
  const fetchedAt = Number(stored.siteFixesFetchedAt) || 0;
  const attemptAt = Number(stored.siteFixesAttemptAt) || 0;
  if (!fetchedAt) {
    return now - attemptAt >= RETRY_MS;
  }
  return now - fetchedAt >= DUE_MS && now - attemptAt >= RETRY_MS;
}

async function bundledFixesText() {
  const response = await fetch(chrome.runtime.getURL("dynamic-theme-fixes.config"));
  if (!response.ok) {
    throw new Error("Bundled site fixes are unreadable");
  }
  return response.text();
}

async function loadOmareaderFixes() {
  try {
    const response = await fetch(chrome.runtime.getURL("omareader-fixes.config"));
    if (!response.ok) {
      customSites = [];
      return;
    }
    customSites = acceptOmareaderFixes(await response.text());
  } catch {
    customSites = [];
  }
}

async function loadFixes() {
  await loadOmareaderFixes();
  const stored = await chrome.storage.local.get({
    siteFixesText: "",
    siteFixesFetchedAt: 0,
    siteFixesAttemptAt: 0,
    siteFixesAutoUpdate: true,
    siteFixesCleanup: 0,
    siteFixesExtensionVersion: "",
  });
  siteFixesAutoUpdate = fixesAutoUpdateEnabled(stored);
  let applied = false;
  if (fixesFromOtherVersion(stored, EXTENSION_VERSION)) {
    // First start after an update: download the list now. The saved one
    // stays in use until the new one arrives.
    await chrome.storage.local.set({ siteFixesFetchedAt: 0, siteFixesAttemptAt: 0 });
    stored.siteFixesFetchedAt = 0;
    stored.siteFixesAttemptAt = 0;
  }
  if (stored.siteFixesText && !storedFixesCurrent(stored)) {
    // An older cleanup saved this list. Use the bundled one, and download
    // again now instead of waiting out the day.
    await chrome.storage.local.set({ siteFixesText: "", siteFixesFetchedAt: 0, siteFixesAttemptAt: 0 });
    stored.siteFixesFetchedAt = 0;
    stored.siteFixesAttemptAt = 0;
  } else {
    try {
      applyFixesText(stored.siteFixesText);
      applied = true;
    } catch {
      // The saved list is unusable. The bundled file is the fallback.
    }
  }
  if (!applied) {
    try {
      applyFixesText(await bundledFixesText());
    } catch {
      sites = null;
      fixesText = "";
    }
  }
  if (fixesDue(stored, Date.now())) {
    void refreshFixes();
  }
}

const MAX_SITE_FIX_BYTES = 3 * 1024 * 1024;

async function readCappedText(response, maxBytes, tooLarge) {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new Error(tooLarge);
  }
  if (!response.body) {
    return response.text();
  }
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      total += value.byteLength;
      if (total > maxBytes) {
        throw new Error(tooLarge);
      }
      chunks.push(value);
    }
  } finally {
    try {
      await reader.cancel();
    } catch {
      // The body is already finished or already cancelled.
    }
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

async function refreshFixes() {
  if (refreshTask) {
    return refreshTask;
  }
  refreshTask = (async () => {
    const attemptAt = Date.now();
    try {
      const stored = await chrome.storage.local.get({
        siteFixesFetchedAt: 0,
        siteFixesAttemptAt: 0,
        siteFixesAutoUpdate: true,
      });
      siteFixesAutoUpdate = fixesAutoUpdateEnabled(stored);
      if (!siteFixesAutoUpdate || !fixesDue(stored, attemptAt)) {
        return;
      }
      await chrome.storage.local.set({ siteFixesAttemptAt: attemptAt });
      const response = await fetch(SITE_FIXES_URL, { cache: "no-store", redirect: "follow" });
      if (!response.ok || !trustedFixesUrl(response.url)) {
        throw new Error("Site-fix download was rejected");
      }
      const text = sanitizeFetchedFixes(
        await readCappedText(response, MAX_SITE_FIX_BYTES, "Site fixes are empty or too large"),
      );
      const changed = applyFixesText(text);
      await chrome.storage.local.set({
        siteFixesText: text,
        siteFixesFetchedAt: Date.now(),
        siteFixesAttemptAt: attemptAt,
        siteFixesCleanup: FIXES_CLEANUP_VERSION,
        siteFixesExtensionVersion: EXTENSION_VERSION,
      });
      if (changed) {
        broadcast();
      }
    } catch {
      try {
        await chrome.storage.local.set({ siteFixesAttemptAt: attemptAt });
      } catch {
        // The list already in memory stays. The next due check will try again.
      }
    } finally {
      refreshTask = null;
    }
  })();
  return refreshTask;
}

function updatesDue(stored, now) {
  const checkedAt = Number(stored.updateCheckedAt) || 0;
  const attemptAt = Number(stored.updateAttemptAt) || 0;
  if (!checkedAt) {
    return now - attemptAt >= RETRY_MS;
  }
  return now - checkedAt >= DUE_MS && now - attemptAt >= RETRY_MS;
}

async function loadUpdate() {
  const stored = await chrome.storage.local.get({
    updateVersion: "",
    updateCheckedFor: "",
    updateCheckedAt: 0,
    updateAttemptAt: 0,
  });
  const restored = restoreUpdate(stored, chrome.runtime.getManifest().version);
  updateVersion = restored.updateVersion;
  updateChecked = restored.updateChecked;
  if (restored.stale) {
    // Saved by another version. Forget it and check now.
    stored.updateCheckedAt = 0;
    stored.updateAttemptAt = 0;
    try {
      await chrome.storage.local.set({ updateVersion: "", updateCheckedAt: 0, updateAttemptAt: 0 });
    } catch {
      // Memory is already cleared. The check below still runs.
    }
  }
  if (updatesDue(stored, Date.now())) {
    void refreshUpdate();
  }
}

async function refreshUpdate() {
  if (updateTask) {
    return updateTask;
  }
  updateTask = (async () => {
    const attemptAt = Date.now();
    try {
      const stored = await chrome.storage.local.get({
        updateCheckedAt: 0,
        updateAttemptAt: 0,
      });
      if (!updatesDue(stored, attemptAt)) {
        return;
      }
      await chrome.storage.local.set({ updateAttemptAt: attemptAt });
      const response = await fetch(RELEASES_URL, { cache: "no-store", redirect: "follow" });
      if (!response.ok || !trustedReleasesUrl(response.url)) {
        throw new Error("Release list was rejected");
      }
      const text = await readCappedText(response, MAX_RELEASES_BYTES, "Release list is too large");
      const data = JSON.parse(text);
      if (!Array.isArray(data)) {
        throw new Error("Release list was rejected");
      }
      const installed = chrome.runtime.getManifest().version;
      const next = newerRelease(data, installed);
      const previous = updateVersion;
      const wasChecked = updateChecked;
      updateVersion = next;
      updateChecked = true;
      try {
        await chrome.storage.local.set({
          updateVersion: next,
          updateCheckedFor: installed,
          updateCheckedAt: Date.now(),
          updateAttemptAt: attemptAt,
        });
      } catch {
        // The open popup follows memory. The next due check will try again.
      }
      if (next !== previous || !wasChecked) {
        broadcast();
      }
    } catch {
      // A failed check must not claim the install is up to date. A newer
      // release already found stays. The next due check tries again.
      const wasChecked = updateChecked;
      if (!updateVersion) {
        updateChecked = false;
      }
      try {
        const patch = { updateAttemptAt: attemptAt };
        if (wasChecked && !updateVersion) {
          patch.updateCheckedAt = 0;
        }
        await chrome.storage.local.set(patch);
      } catch {
        // The open popup follows memory. The next due check will try again.
      }
      if (wasChecked && !updateChecked) {
        broadcast();
      }
    } finally {
      updateTask = null;
    }
  })();
  return updateTask;
}

// Dark glasses while this tab is themed. Light glasses when Omareader is off,
// or when this site is paused.
function iconMode(host) {
  if (!enabled || (host && pausedSites.includes(host))) {
    return "light";
  }
  return "dark";
}

function iconPaths(mode) {
  const path = {};
  for (const size of [16, 32, 48, 128]) {
    path[size] = `icon-${mode}-${size}.png`;
  }
  return path;
}

function applyTabIcon(tabId, host) {
  const path = iconPaths(iconMode(host));
  if (typeof tabId === "number") {
    chrome.action.setIcon({ tabId, path });
    return;
  }
  chrome.action.setIcon({ path });
}

function applyIcon(tabId, url) {
  applyTabIcon(tabId, typeof url === "string" ? hostFromUrl(url) : "");
}

function tabHost(tab) {
  return hostFromUrl(tab?.url) || hostFromUrl(tab?.pendingUrl);
}

// A tab with no url yet keeps its current icon while Omareader is on.
// Guessing from an empty host would paint the dark glasses over a paused site.
function applyOpenTab(tab) {
  if (!tab || typeof tab.id !== "number") {
    return;
  }
  const host = tabHost(tab);
  if (!host && enabled) {
    return;
  }
  applyTabIcon(tab.id, host);
}

function applyAllIcons() {
  applyTabIcon(undefined, "");
  chrome.tabs.query({}, (tabs) => {
    if (chrome.runtime.lastError || !Array.isArray(tabs)) {
      return;
    }
    for (const tab of tabs) {
      applyOpenTab(tab);
    }
  });
}

function rememberPalette(next) {
  const incoming = paletteFromHost(next);
  if (!incoming) {
    hostError = hostFailureText("", "Omarchy theme colors are unreadable");
    broadcast();
    return;
  }
  palette = incoming;
  chrome.storage.local.set({ palette });
  chrome.storage.session.set({ palette });
  applyIcon();
  broadcast();
}

// The popup's font: what Omarchy set as the system monospace font.
function rememberFont(family, faces) {
  const next = fontFromHost({ family });
  const nextFaces = fontFacesFromHost(faces);
  if (next !== font || nextFaces.join("\n") !== fontFaces.join("\n")) {
    font = next;
    fontFaces = nextFaces;
    chrome.storage.local.set({ font, fontFaces });
  }
}

const EARLY_ID = "omareader-early";

async function syncEarlyCss() {
  try {
    await chrome.scripting.unregisterContentScripts({ ids: [EARLY_ID] });
  } catch {
    // The early sheet is not registered yet.
  }
  if (!enabled) {
    return;
  }
  const script = {
    id: EARLY_ID,
    matches: ["<all_urls>"],
    css: ["early.css"],
    runAt: "document_start",
    allFrames: true,
  };
  const excludeMatches = pausedSites.map((host) => `*://${host}/*`);
  if (excludeMatches.length) {
    script.excludeMatches = excludeMatches;
  }
  try {
    await chrome.scripting.registerContentScripts([script]);
  } catch {
    // A bad paused host must not stop the rest of the worker.
  }
}

function connectHost() {
  if (nativePort) {
    return;
  }
  let port;
  try {
    port = chrome.runtime.connectNative(HOST);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    hostError = hostFailureText(message, "Theme host disconnected");
    scheduleReconnect();
    broadcast();
    return;
  }
  nativePort = port;
  disarmReconnectAlarm();
  port.onMessage.addListener((message) => {
    if (!message || typeof message !== "object") {
      return;
    }
    if (message.type === "error") {
      hostError = hostFailureText(message.message, "Omarchy theme is unreadable");
      broadcast();
      return;
    }
    if (message.type === "palette" && paletteFromHost(message)) {
      hostError = "";
      reconnectDelay = RECONNECT_MIN_MS;
      rememberFont(message.font, message.fontFaces);
      rememberPalette(message);
      return;
    }
    if (message.type === "palette") {
      hostError = hostFailureText("", "Omarchy theme colors are unreadable");
      broadcast();
    }
  });
  port.onDisconnect.addListener(() => {
    nativePort = null;
    const message = chrome.runtime.lastError?.message || "";
    hostError = hostFailureText(message, "Theme host disconnected");
    broadcast();
    scheduleReconnect();
  });
  try {
    port.postMessage({ type: "hello" });
  } catch {
    nativePort = null;
    scheduleReconnect();
  }
}

function armReconnectAlarm() {
  chrome.alarms.create("reconnect", { periodInMinutes: 1 });
}

function disarmReconnectAlarm() {
  try {
    chrome.alarms.clear("reconnect");
  } catch {
    // The alarm is already gone, or this wake has no alarms API.
  }
}

function scheduleReconnect() {
  if (reconnectTimer) {
    return;
  }
  armReconnectAlarm();
  const step = nextDelay(reconnectDelay);
  reconnectDelay = step.next;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connectHost();
  }, step.delay);
}

function setSiteFixesAutoUpdate(enabled) {
  siteFixesAutoUpdate = enabled !== false;
  chrome.storage.local.set({ siteFixesAutoUpdate });
  broadcast();
  if (siteFixesAutoUpdate) {
    void refreshFixes();
  }
}

function setEnabled(value) {
  enabled = Boolean(value);
  chrome.storage.local.set({ enabled });
  applyAllIcons();
  broadcast();
  void syncEarlyCss();
}

function setSitePaused(host, paused) {
  host = normalizeHost(host);
  if (!host) {
    return;
  }
  const next = new Set(pausedSites);
  if (paused) {
    next.add(host);
  } else {
    next.delete(host);
  }
  pausedSites = [...next].sort();
  chrome.storage.local.set({ pausedSites });
  applyAllIcons();
  broadcast();
  void syncEarlyCss();
}

chrome.runtime.onConnect.addListener((port) => {
  if (port.name === THEME_RESOURCE) {
    if (port.sender?.id !== chrome.runtime.id || !port.sender.tab) {
      return;
    }
    port.onMessage.addListener((message) => {
      readThemeResource(message?.url, fetch).then((result) => {
        try {
          port.postMessage(result);
        } catch {
          // The content script is already gone.
        }
      });
    });
    return;
  }
  if (port.name !== "client") {
    return;
  }
  clients.add(port);
  port.onDisconnect.addListener(() => clients.delete(port));
  port.onMessage.addListener((message) => {
    if (!message || typeof message !== "object") {
      return;
    }
    if (message.type === "getState") {
      if (typeof message.url === "string") {
        pageUrls.set(port, message.url);
      }
      postTo(port);
      return;
    }
    // Pages report the extension proxy. That message must not change other settings.
    if (message.type === "darkReaderExtension" && port.sender?.tab) {
      void noteDarkReaderExtension();
      return;
    }
    // Content scripts share the "client" port name. Only extension pages may change settings.
    if (!fromExtensionPage(port.sender, EXTENSION_ORIGIN)) {
      return;
    }
    if (message.type === "setEnabled") {
      setEnabled(message.enabled);
    } else if (message.type === "setSitePaused") {
      setSitePaused(message.host, Boolean(message.paused));
    } else if (message.type === "darkReaderChoice") {
      void resolveDarkReader(Boolean(message.disable));
    } else if (message.type === "setSiteFixesAutoUpdate") {
      setSiteFixesAutoUpdate(message.enabled);
    }
  });
  postTo(port);
  if (!nativePort) {
    connectHost();
  }
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === "site-fixes") {
    void refreshFixes();
    return;
  }
  if (alarm.name === "update") {
    void refreshUpdate();
    return;
  }
  // A pending backoff timer already covers this wake. Don't start a second attempt.
  if (alarm.name === "reconnect" && !nativePort && !reconnectTimer) {
    connectHost();
  }
});

let commandBadgeTimer = null;
let commandBadgeTarget = null;

function paintBadgeText(details) {
  chrome.action.setBadgeText(details, () => {
    void chrome.runtime.lastError;
  });
}

function paintBadgeColor(details) {
  chrome.action.setBadgeBackgroundColor(details, () => {
    void chrome.runtime.lastError;
  });
}

function clearCommandBadge(target) {
  if (!target) {
    return;
  }
  if (typeof target.tabId === "number") {
    paintBadgeText({ tabId: target.tabId, text: "" });
    return;
  }
  if (darkReaderPrompt) {
    paintBadgeText({ text: "!" });
    paintBadgeColor({ color: "#9ECE6A" });
    return;
  }
  paintBadgeText({ text: "" });
}

function showCommandBadge(tabId, text) {
  if (commandBadgeTimer) {
    clearTimeout(commandBadgeTimer);
    commandBadgeTimer = null;
    clearCommandBadge(commandBadgeTarget);
  }
  const target = typeof tabId === "number" ? { tabId } : {};
  commandBadgeTarget = target;
  paintBadgeText({ ...target, text });
  paintBadgeColor({ ...target, color: "#9ECE6A" });
  commandBadgeTimer = setTimeout(() => {
    commandBadgeTimer = null;
    clearCommandBadge(target);
    commandBadgeTarget = null;
  }, COMMAND_BADGE_MS);
}

function focusedReaderTab() {
  return new Promise((resolve) => {
    try {
      chrome.tabs.query({ active: true, lastFocusedWindow: true }, (tabs) => {
        if (chrome.runtime.lastError || !Array.isArray(tabs)) {
          resolve(undefined);
          return;
        }
        resolve(tabs[0]);
      });
    } catch {
      resolve(undefined);
    }
  });
}

async function applyReaderCommand(command, tab) {
  const effect = await runReaderCommand(command, tab, {
    isEnabled: () => enabled,
    isPaused: (host) => pausedSites.includes(host),
    focusedTab: focusedReaderTab,
  });
  if (!effect) {
    return;
  }
  if (effect.type === "setEnabled") {
    setEnabled(effect.enabled);
    showCommandBadge(effect.tabId, effect.badge);
    return;
  }
  if (effect.type === "setSitePaused") {
    setSitePaused(effect.host, effect.paused);
    // The query inside setSitePaused also paints every open tab. Set this tab
    // from the host the command just toggled, including when that tab has no url yet.
    if (typeof effect.tabId === "number") {
      applyTabIcon(effect.tabId, effect.host);
    }
    // The same ON or OFF label as the everywhere shortcut, for this site only.
    showCommandBadge(effect.tabId, effect.badge);
  }
}

chrome.commands.onCommand.addListener((command, tab) => {
  void applyReaderCommand(command, tab);
});

chrome.tabs.onActivated.addListener(({ tabId }) => {
  chrome.tabs.get(tabId, (tab) => {
    if (chrome.runtime.lastError || !tab) {
      return;
    }
    applyOpenTab(tab);
  });
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.url || changeInfo.status === "loading") {
    applyOpenTab({
      id: tabId,
      url: typeof changeInfo.url === "string" ? changeInfo.url : tab.url,
      pendingUrl: tab.pendingUrl,
    });
  }
});

function showDarkReaderPrompt(known) {
  darkReaderPrompt = true;
  darkReaderKnown = known;
  chrome.action.setBadgeText({ text: "!" });
  chrome.action.setBadgeBackgroundColor({ color: "#9ECE6A" });
}

async function managementGranted() {
  try {
    return (await chrome.permissions.contains({ permissions: ["management"] })) === true;
  } catch {
    return false;
  }
}

async function resolveDarkReader(disable) {
  darkReaderPrompt = false;
  darkReaderKnown = false;
  chrome.action.setBadgeText({ text: "" });
  // A missing permission means keep. Do not call management without it.
  const granted = disable ? await managementGranted() : false;
  if (granted) {
    chrome.management.setEnabled(DARK_READER_ID, false, () => {
      void chrome.runtime.lastError;
    });
  }
  chrome.storage.local.set({ darkReaderChoice: disable && granted ? "off" : "keep" });
  broadcast();
}

async function lookupDarkReaderEnabled() {
  try {
    const info = await chrome.management.get(DARK_READER_ID);
    return info?.enabled === true;
  } catch {
    return false;
  }
}

async function considerDarkReader(stored) {
  // darkReaderOffered is the previous release, which turned Dark Reader off
  // without asking. Don't ask those installs again.
  const granted = await managementGranted();
  const extensionEnabled = granted ? await lookupDarkReaderEnabled() : null;
  const decision = decideDarkReaderPrompt({
    stored,
    managementGranted: granted,
    extensionEnabled,
    proxyInjected: false,
  });
  if (decision.prompt) {
    showDarkReaderPrompt(decision.known);
  }
}

async function noteDarkReaderExtension() {
  if (darkReaderPrompt) {
    return;
  }
  const stored = await chrome.storage.local.get({
    darkReaderChoice: "",
    darkReaderOffered: false,
  });
  if (darkReaderPrompt) {
    return;
  }
  const granted = await managementGranted();
  const extensionEnabled = granted ? await lookupDarkReaderEnabled() : null;
  const decision = decideDarkReaderPrompt({
    stored,
    managementGranted: granted,
    extensionEnabled,
    proxyInjected: true,
  });
  if (!decision.prompt) {
    return;
  }
  showDarkReaderPrompt(decision.known);
  broadcast();
}

async function start() {
  try {
    await chrome.storage.session.setAccessLevel({ accessLevel: "TRUSTED_AND_UNTRUSTED_CONTEXTS" });
  } catch {
    // Content scripts then wait for the port.
  }
  const stored = await chrome.storage.local.get({
    enabled: true,
    pausedSites: [],
    palette: null,
    font: "",
    fontFaces: [],
    darkReaderChoice: "",
    darkReaderOffered: false,
  });
  enabled = stored.enabled !== false;
  pausedSites = Array.isArray(stored.pausedSites)
    ? stored.pausedSites.map(normalizeHost).filter(Boolean)
    : [];
  font = fontFromHost({ family: stored.font });
  fontFaces = fontFacesFromHost(stored.fontFaces);
  palette = paletteFromHost(stored.palette);
  if (palette?.background && palette?.foreground) {
    chrome.storage.session.set({ palette });
  }
  await loadFixes();
  await loadUpdate();
  applyAllIcons();
  await considerDarkReader(stored);
  // The reconnect alarm is created only while the host is down.
  // Recreating these alarms on every wake would push the daily checks out forever.
  if (!(await chrome.alarms.get("site-fixes"))) {
    chrome.alarms.create("site-fixes", { periodInMinutes: 24 * 60 });
  }
  if (!(await chrome.alarms.get("update"))) {
    chrome.alarms.create("update", { periodInMinutes: 24 * 60 });
  }
  await syncEarlyCss();
  connectHost();
  broadcast();
}

start();
