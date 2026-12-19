// SPDX-License-Identifier: MIT
// Privacy-safe helpers for reporting or tuning a site from the popup.
// Public GitHub issues include only the site's origin (scheme + host + port).
// Local agent prompts include origin + pathname so the agent knows which page
// to inspect, while still stripping userinfo, query parameters, and fragments
// and blocking browser pages and local/private hosts.

import { blockedThemeHost } from "./theme-fetch.js";
import { REPO_URL } from "./update-notice.js";

const THEME_LIMIT = 80;
const VERSION_LIMIT = 32;
const EXTENSION_ID = "mhglniaepbokfgnpeennihlifandcgjh";
const NATIVE_HOST_NAME = "com.bhp.omareader";

function cleanText(value, limit) {
  return String(value ?? "")
    .replace(/[\r\n]+/g, " ")
    .trim()
    .slice(0, limit);
}

function parseReportableUrl(url) {
  let parsed;
  try {
    parsed = new URL(String(url ?? ""));
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return null;
  }
  if (blockedThemeHost(parsed.hostname)) {
    return null;
  }
  return parsed;
}

// Public http(s) origin only. Returns "" for browser pages, localhost,
// private IPs, and local network domains (.local, .lan, .internal, etc.).
export function reportableOrigin(url) {
  const parsed = parseReportableUrl(url);
  return parsed ? parsed.origin : "";
}

// Public http(s) origin + pathname for the local agent prompt. Keeps the
// page path while stripping userinfo, query parameters, and fragments, and
// applying the same private/local host blocklist as reportableOrigin.
export function reportableAgentUrl(url) {
  const parsed = parseReportableUrl(url);
  return parsed ? `${parsed.origin}${parsed.pathname}` : "";
}

function themeLabel(theme, mode) {
  const name = cleanText(theme, THEME_LIMIT);
  const scheme = mode === "light" ? "light" : mode === "dark" ? "dark" : "";
  if (name && scheme) {
    return `${name} (${scheme})`;
  }
  return name || scheme || "unknown";
}

export function reportIssueUrl({ url, version, theme, mode }) {
  const origin = reportableOrigin(url);
  if (!origin) {
    return "";
  }
  const host = new URL(origin).hostname;
  const params = new URLSearchParams({
    template: "site-tuning.yml",
    title: `Site tuning: ${host}`,
    site: origin,
    theme: themeLabel(theme, mode),
  });
  const ver = cleanText(version, VERSION_LIMIT);
  if (ver) {
    params.set("version", ver.startsWith("v") ? ver : `v${ver}`);
  }
  return `${REPO_URL}/issues/new?${params.toString()}`;
}

export function agentTunePrompt({ url, theme, mode }) {
  const target = reportableAgentUrl(url);
  if (!target) {
    return "";
  }
  const activeTheme = themeLabel(theme, mode);
  return [
    `Tune ${target} in Omareader (currently hard to read under theme "${activeTheme}").`,
    `1. Open my local badenpiland/omareader checkout (or fork and clone it if I don't have it yet).`,
    `2. Read docs/site-tuning.md and run: node scripts/check-site-fix.mjs ${target}`,
    `3. Inspect ${target} and add a minimal, semantic fix in src/omareader-fixes.config (never edit vendor/).`,
    `4. Run npm test, npm run lint, and npm run build.`,
    `5. Launch a visual preview on my desktop so I can inspect ${target}: create a temporary browser profile with mktemp -d, write NativeMessagingHosts/${NATIVE_HOST_NAME}.json pointing to $HOME/.local/share/omareader/omareader-host (or /usr/lib/omareader/omareader-host) with allowed_origins ["chrome-extension://${EXTENSION_ID}/"], and open ${target} with dist/ loaded via --user-data-dir and --load-extension (prefer chromium, brave, brave-origin, helium, or edge; if only branded Google Chrome is installed and ignores --load-extension, guide me to load dist/ via chrome://extensions or see docs/site-tuning.md). Leave the window open for me to inspect, and clean up the temporary profile afterward.`,
    `6. Once I confirm it looks good, offer to open a clean PR against main with no private info.`,
  ].join("\n");
}
