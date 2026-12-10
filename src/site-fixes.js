// SPDX-License-Identifier: MIT
// URL matching follows Dark Reader's isURLMatched (darkreader 4.9.133).

const COMMANDS = {
  INVERT: "invert",
  CSS: "css",
  "IGNORE INLINE STYLE": "ignoreInlineStyle",
  "IGNORE IMAGE ANALYSIS": "ignoreImageAnalysis",
  "IGNORE CSS URL": "ignoreCSSUrl",
};

// Pinned to Dark Reader 4.9.133. The vendored copy is the offline fallback.
export const SITE_FIXES_URL =
  "https://raw.githubusercontent.com/darkreader/darkreader/92637d8c3fbb210853c005e3f25dbbec46dd21fc/src/config/dynamic-theme-fixes.config";

const MAX_SITE_FIX_CHARS = 3 * 1024 * 1024;

function dataUrlValue(raw) {
  let value = raw.trim();
  const quote = value[0];
  if ((quote === '"' || quote === "'") && value.endsWith(quote) && value.length >= 2) {
    value = value.slice(1, -1).trim();
  }
  return value.toLowerCase().startsWith("data:");
}

function urlCallEnd(text, from) {
  let quote = "";
  for (let index = from; index < text.length; index += 1) {
    const char = text[index];
    if (quote) {
      if (char === "\\") {
        index += 1;
        continue;
      }
      if (char === quote) {
        quote = "";
      }
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (char === ")") {
      return index;
    }
  }
  return -1;
}

// Drop any url() that is not a data: URL from one line of CSS. A url() left
// open at the end of the line drops the rest of that line, never the file.
function stripRemoteUrls(line) {
  const lower = line.toLowerCase();
  let out = "";
  let cursor = 0;
  while (cursor < line.length) {
    const start = lower.indexOf("url(", cursor);
    if (start < 0) {
      out += line.slice(cursor);
      break;
    }
    out += line.slice(cursor, start);
    const end = urlCallEnd(line, start + 4);
    if (end < 0) {
      break;
    }
    if (dataUrlValue(line.slice(start + 4, end))) {
      out += line.slice(start, end + 1);
    }
    cursor = end + 1;
  }
  return out;
}

// CSS lets an escape stand for any letter, so "\\75 rl(" is url(. Decode the
// escaped letters before looking for calls that fetch. Any other escaped
// character, such as "\\(" in a Tailwind class name, is literal text and can't
// open a call, so it decodes to a placeholder.
function cssUnescape(text) {
  const letter = (char) => (/^[a-z-]$/i.test(char) ? char : "\ufffd");
  return text
    .replace(/\\([0-9a-f]{1,6})[ \t]?/gi, (_, hex) => {
      const code = parseInt(hex, 16);
      return code > 0 && code <= 0x10ffff ? letter(String.fromCodePoint(code)) : "\ufffd";
    })
    .replace(/\\(.)/g, (_, char) => letter(char));
}

const FETCHING_CALL = /url\(|image-set\(|@import/g;

function fetchingCalls(text) {
  return (text.toLowerCase().match(FETCHING_CALL) || []).length;
}

// One line of a CSS section, cleaned. A line is dropped whole when escapes
// hide a fetching call, or when image-set() still names a file by a plain
// string, which loads it the same as url() does.
function cleanCssLine(line) {
  if (fetchingCalls(cssUnescape(line)) !== fetchingCalls(line)) {
    return null;
  }
  const cleaned = stripRemoteUrls(line.replace(/@import\b[^;]*(;|$)/gi, ""));
  if (/image-set\(/i.test(cleaned) && /image-set\([^)]*["'](?!data:)/i.test(cleaned)) {
    return null;
  }
  return cleaned;
}

const COMMAND_LINE = /^[A-Z]+(\s[A-Z]+){0,2}$/;
const BLOCK_SEPARATOR = /^\s*={2,}\s*$/;

// Drop @import and any url() or image-set() file that is not a data: URL from
// CSS sections, one line at a time, including ones spelled with CSS escapes. Selector lists such as INVERT can quote a url( inside an
// attribute selector. Those are only text, so they stay, unless the line also
// has a brace and could close the selector and start a rule of its own.
export function sanitizeFetchedFixes(text) {
  let inCss = false;
  return String(text)
    .replace(/\r/g, "")
    .split("\n")
    .flatMap((line) => {
      if (BLOCK_SEPARATOR.test(line)) {
        inCss = false;
        return [line];
      }
      if (COMMAND_LINE.test(line)) {
        inCss = line.trim() === "CSS";
        return [line];
      }
      const lower = line.toLowerCase();
      if (!inCss) {
        if (lower.includes("@import") || (lower.includes("url(") && /[{}]/.test(line))) {
          return [];
        }
        return [line];
      }
      const cleaned = cleanCssLine(line);
      return cleaned === null ? [] : [cleaned];
    })
    .join("\n");
}

// Bumped whenever sanitizeFetchedFixes changes what it keeps. A list saved by
// an older cleanup is set aside on startup and downloaded again. The cleanup
// before 0.4.0 dropped every site after versus.io, and that cut-down list
// stayed in use after the update until the next daily download.
export const FIXES_CLEANUP_VERSION = 2;

export function storedFixesCurrent(stored) {
  return Number(stored?.siteFixesCleanup) === FIXES_CLEANUP_VERSION;
}

// A list downloaded by another version of Omareader. After every update the
// list is downloaded again on the first start, instead of waiting for the
// daily check.
export function fixesFromOtherVersion(stored, version) {
  return String(stored?.siteFixesExtensionVersion || "") !== String(version || "");
}

// Missing or true keeps the daily download. Only an explicit false opts out.
export function fixesAutoUpdateEnabled(stored) {
  return stored?.siteFixesAutoUpdate !== false;
}

export function trustedFixesUrl(url) {
  try {
    const parsed = new URL(url);
    return (
      parsed.protocol === "https:" &&
      parsed.hostname === "raw.githubusercontent.com" &&
      parsed.pathname.startsWith("/darkreader/darkreader/") &&
      parsed.pathname.endsWith("/src/config/dynamic-theme-fixes.config")
    );
  } catch {
    return false;
  }
}

export function parseDynamicThemeFixes(text, options = {}) {
  const strict = options.strict === true;
  const sites = [];
  const blocks = text.replace(/\r/g, "").split(/^\s*={2,}\s*$/gm);
  for (const block of blocks) {
    const lines = block.split("\n");
    const commandIndices = [];
    lines.forEach((line, index) => {
      if (/^[A-Z]+(\s[A-Z]+){0,2}$/.test(line)) {
        commandIndices.push(index);
      }
    });
    if (commandIndices.length === 0) {
      continue;
    }
    const site = {
      url: lines
        .slice(0, commandIndices[0])
        .map((line) => line.trim())
        .filter(Boolean),
    };
    commandIndices.forEach((commandIndex, index) => {
      const command = lines[commandIndex].trim();
      const prop = COMMANDS[command];
      if (!prop) {
        if (strict) {
          throw new Error(`Unknown site-fix command: ${command}`);
        }
        return;
      }
      const end = index === commandIndices.length - 1 ? lines.length : commandIndices[index + 1];
      const valueText = lines.slice(commandIndex + 1, end).join("\n");
      site[prop] =
        command === "CSS"
          ? valueText.trim()
          : valueText
              .split("\n")
              .map((line) => line.trim())
              .filter(Boolean);
    });
    sites.push(site);
  }
  return sites;
}

// Reject the whole file unless it is a size-capped Dark Reader config whose
// commands this build understands and whose first block is the common "*".
export function acceptSiteFixes(text) {
  if (typeof text !== "string" || text.length === 0 || text.length > MAX_SITE_FIX_CHARS) {
    throw new Error("Site fixes are empty or too large");
  }
  const sites = parseDynamicThemeFixes(text, { strict: true });
  if (sites[0]?.url?.[0] !== "*") {
    throw new Error("Site fixes are missing the common block");
  }
  return sites;
}

const UNIVERSAL_CSS_RULE = /(?:^|[},;])\s*(?:body\s+)?\*\s*\{/i;

// Validate Omareader's own layered override file (src/omareader-fixes.config).
// Allows an empty (comment-only) file, and enforces strict safety and quality
// guardrails on every block so human and agent PRs are checked automatically.
export function acceptOmareaderFixes(text) {
  if (typeof text !== "string" || text.length > MAX_SITE_FIX_CHARS) {
    throw new Error("Omareader fixes are unreadable or too large");
  }
  const normalized = text.replace(/\r/g, "");
  if (sanitizeFetchedFixes(normalized) !== normalized) {
    throw new Error("Omareader fixes must not contain remote URLs or @import");
  }
  const rawBlocks = normalized.split(/^\s*={2,}\s*$/gm);
  const seenPatterns = new Set();
  const sites = [];
  for (const rawBlock of rawBlocks) {
    const lines = rawBlock.split("\n");
    const nonBlank = lines.map((line) => line.trim()).filter(Boolean);
    if (nonBlank.length === 0 || nonBlank.every((line) => line.startsWith("#"))) {
      continue;
    }
    const firstNonBlank = nonBlank[0];
    if (!firstNonBlank.startsWith("#")) {
      throw new Error("Omareader fix block is missing a leading # comment");
    }
    const stripped = lines
      .filter((line, index) => {
        const trimmed = line.trim();
        if (!trimmed.startsWith("#")) {
          return true;
        }
        // Only strip comments before the first command so hex colors or ID selectors in CSS stay intact.
        const firstCommand = lines.findIndex((item) => COMMAND_LINE.test(item));
        return firstCommand >= 0 && index > firstCommand;
      })
      .join("\n");
    const parsed = parseDynamicThemeFixes(stripped, { strict: true });
    if (parsed.length !== 1 || parsed[0].url.length === 0) {
      throw new Error("Omareader fix block is missing a domain or command");
    }
    const site = parsed[0];
    for (const pattern of site.url) {
      if (pattern === "*") {
        throw new Error("Omareader fixes must not define a global * block");
      }
      const key = pattern.toLowerCase();
      if (seenPatterns.has(key)) {
        throw new Error(`Duplicate Omareader fix pattern: ${pattern}`);
      }
      seenPatterns.add(key);
    }
    if (typeof site.css === "string" && UNIVERSAL_CSS_RULE.test(site.css)) {
      throw new Error("Omareader fixes must not use universal * CSS rules");
    }
    sites.push(site);
  }
  return sites;
}

function prepareURL(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  const hostParts = parsed.hostname.split(".").reverse();
  const pathParts = parsed.pathname.split("/").slice(1);
  if (pathParts.length && !pathParts[pathParts.length - 1]) {
    pathParts.pop();
  }
  return { hostParts, pathParts, port: parsed.port, protocol: parsed.protocol };
}

function preparePattern(pattern) {
  if (!pattern) {
    return null;
  }
  let exactStart = pattern.startsWith("^");
  let exactEnd = pattern.endsWith("$");
  if (exactStart) {
    pattern = pattern.slice(1);
  }
  if (exactEnd) {
    pattern = pattern.slice(0, -1);
  }
  let protocol = "";
  const protocolIndex = pattern.indexOf("://");
  if (protocolIndex > 0) {
    protocol = pattern.slice(0, protocolIndex + 1);
    pattern = pattern.slice(protocolIndex + 3);
  }
  const slashIndex = pattern.indexOf("/");
  const host = slashIndex < 0 ? pattern : pattern.slice(0, slashIndex);
  let hostName = host;
  let isIPv6 = false;
  let ipV6End = -1;
  if (host.startsWith("[")) {
    ipV6End = host.indexOf("]");
    if (ipV6End > 0) {
      isIPv6 = true;
    }
  }
  let port = "*";
  const portIndex = host.lastIndexOf(":");
  if (portIndex >= 0 && (!isIPv6 || ipV6End < portIndex)) {
    hostName = host.slice(0, portIndex);
    port = host.slice(portIndex + 1);
  }
  if (isIPv6) {
    try {
      hostName = new URL(`http://${hostName}`).hostname;
    } catch {
      // Keep the raw host when it is not a URL.
    }
  }
  const hostParts = hostName.split(".").reverse();
  const path = slashIndex < 0 ? "" : pattern.slice(slashIndex + 1);
  const pathParts = path ? path.split("/") : [];
  if (pathParts.length && !pathParts[pathParts.length - 1]) {
    pathParts.pop();
  }
  return { hostParts, pathParts, port, exactStart, exactEnd, protocol };
}

function matchPrepared(url, pattern) {
  if (
    !url ||
    !pattern ||
    pattern.hostParts.length > url.hostParts.length ||
    (pattern.exactStart && pattern.hostParts.length !== url.hostParts.length) ||
    (pattern.exactEnd && pattern.pathParts.length !== url.pathParts.length) ||
    (pattern.port !== "*" && pattern.port !== url.port) ||
    (pattern.protocol && pattern.protocol !== url.protocol)
  ) {
    return false;
  }
  for (let i = 0; i < pattern.hostParts.length; i++) {
    if (pattern.hostParts[i] !== "*" && pattern.hostParts[i] !== url.hostParts[i]) {
      return false;
    }
  }
  const last = pattern.hostParts[pattern.hostParts.length - 1];
  if (
    pattern.hostParts.length >= 2 &&
    last !== "*" &&
    (pattern.hostParts.length < url.hostParts.length - 1 ||
      (pattern.hostParts.length === url.hostParts.length - 1 &&
        url.hostParts[url.hostParts.length - 1] !== "www"))
  ) {
    return false;
  }
  if (pattern.pathParts.length === 0) {
    return true;
  }
  if (pattern.pathParts.length > url.pathParts.length) {
    return false;
  }
  for (let i = 0; i < pattern.pathParts.length; i++) {
    if (pattern.pathParts[i] !== "*" && pattern.pathParts[i] !== url.pathParts[i]) {
      return false;
    }
  }
  return true;
}

const isRegExpPattern = (pattern) => pattern.startsWith("/") && pattern.endsWith("/") && pattern.length > 2;

// Each site's patterns, prepared once per parsed list. Preparing them on every
// lookup parsed all ~3,400 patterns, and the page URL once per pattern, for
// every frame.
const preparedSites = new WeakMap();

function preparedPatterns(site) {
  let prepared = preparedSites.get(site);
  if (!prepared) {
    prepared = (site.url || []).map((pattern) => {
      if (!isRegExpPattern(pattern)) {
        return preparePattern(pattern);
      }
      try {
        return new RegExp(pattern.slice(1, -1));
      } catch {
        return null;
      }
    });
    preparedSites.set(site, prepared);
  }
  return prepared;
}

function bestMatch(url, preparedURL, sites, startIndex) {
  if (!Array.isArray(sites) || sites.length <= startIndex) {
    return null;
  }
  const matches = (pattern) => (pattern instanceof RegExp ? pattern.test(url) : matchPrepared(preparedURL, pattern));
  let best = null;
  let bestLength = -1;
  for (let i = startIndex; i < sites.length; i++) {
    const patterns = sites[i].url || [];
    if (!preparedPatterns(sites[i]).some(matches)) {
      continue;
    }
    const specificity = patterns[0]?.length || 0;
    if (!best || bestLength < specificity) {
      best = sites[i];
      bestLength = specificity;
    }
  }
  return best;
}

export function fixesFor(url, sites, overrides = null) {
  if (!Array.isArray(sites) || sites.length === 0 || sites[0].url?.[0] !== "*") {
    return null;
  }
  const preparedURL = prepareURL(url);
  const darkReaderBest = bestMatch(url, preparedURL, sites, 1);
  const omareaderBest = bestMatch(url, preparedURL, overrides, 0);
  const chosen = [sites[0]];
  if (darkReaderBest) {
    chosen.push(darkReaderBest);
  }
  if (omareaderBest) {
    chosen.push(omareaderBest);
  }
  return {
    invert: chosen.flatMap((site) => site.invert || []),
    css: chosen
      .map((site) => site.css)
      .filter(Boolean)
      .join("\n"),
    ignoreInlineStyle: chosen.flatMap((site) => site.ignoreInlineStyle || []),
    ignoreImageAnalysis: chosen.flatMap((site) => site.ignoreImageAnalysis || []),
    ignoreCSSUrl: chosen.flatMap((site) => site.ignoreCSSUrl || []),
  };
}
