#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Inspect Dark Reader + Omareader site fixes and hue mode for a URL.
// Usage: node scripts/check-site-fix.mjs https://example.com

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { acceptOmareaderFixes, acceptSiteFixes, fixesFor } from "../src/site-fixes.js";
import { spreadsHues } from "../src/spread-sites.js";

const target = process.argv[2];
if (!target) {
  process.stderr.write("Usage: node scripts/check-site-fix.mjs <url>\n");
  process.exit(1);
}

let parsed;
try {
  parsed = new URL(target);
} catch {
  process.stderr.write(`Invalid URL: ${target}\n`);
  process.exit(1);
}
if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
  process.stderr.write(`URL must use http:// or https://: ${target}\n`);
  process.exit(1);
}

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const darkReaderText = readFileSync(join(root, "vendor/darkreader/dynamic-theme-fixes.config"), "utf8");
const omareaderText = readFileSync(join(root, "src/omareader-fixes.config"), "utf8");

const darkReaderSites = acceptSiteFixes(darkReaderText);
const omareaderSites = acceptOmareaderFixes(omareaderText);

const darkReaderOnly = fixesFor(parsed.href, darkReaderSites);
const merged = fixesFor(parsed.href, darkReaderSites, omareaderSites);
const omareaderOnly = fixesFor(parsed.href, [{ url: ["*"] }, ...omareaderSites]);

const report = {
  url: parsed.href,
  hueMode: spreadsHues(parsed.href) ? "spread" : "snap",
  darkReaderMatch: darkReaderOnly,
  omareaderOverride: omareaderOnly,
  merged,
};

process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
