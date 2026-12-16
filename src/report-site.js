// SPDX-License-Identifier: MIT
// Privacy-safe helpers for reporting or tuning a site from the popup.
// Only the site's origin (scheme + host + optional port) is ever included:
// paths, query parameters, fragments, and private/local hosts are excluded.

import { blockedThemeHost } from "./theme-fetch.js";
import { REPO_URL } from "./update-notice.js";

const THEME_LIMIT = 80;
const VERSION_LIMIT = 32;

function cleanText(value, limit) {
  return String(value ?? "")
    .replace(/[\r\n]+/g, " ")
    .trim()
    .slice(0, limit);
}

// Public http(s) origin only. Returns "" for browser pages, localhost,
// private IPs, and local network domains (.local, .lan, .internal, etc.).
export function reportableOrigin(url) {
  let parsed;
  try {
    parsed = new URL(String(url ?? ""));
  } catch {
    return "";
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return "";
  }
  if (blockedThemeHost(parsed.hostname)) {
    return "";
  }
  return parsed.origin;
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
  const origin = reportableOrigin(url);
  if (!origin) {
    return "";
  }
  const activeTheme = themeLabel(theme, mode);
  return [
    `Tune ${origin} in Omareader (currently hard to read under theme "${activeTheme}").`,
    `1. Open my local badenpiland/omareader checkout (or fork and clone it if I don't have it yet).`,
    `2. Read docs/site-tuning.md and run: node scripts/check-site-fix.mjs ${origin}`,
    `3. Add a minimal, semantic fix in src/omareader-fixes.config (never edit vendor/).`,
    `4. Run npm test and npm run build, then pause so I can visually verify dist/ on ${origin}.`,
    `5. Once I confirm it looks good, offer to open a clean PR against main with no private info.`,
  ].join("\n");
}
