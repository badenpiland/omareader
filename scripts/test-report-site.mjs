import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { agentTunePrompt, reportableOrigin, reportIssueUrl } from "../src/report-site.js";

// Public URLs reduce to origin only: no path, query, hash, or userinfo.
assert.equal(
  reportableOrigin("https://user:secret@example.com/private/doc/123?token=abc#section"),
  "https://example.com",
);
assert.equal(reportableOrigin("http://news.example.org:8080/item?id=1"), "http://news.example.org:8080");

// Browser pages, local/private hosts, and invalid URLs are hidden.
for (const blocked of [
  "",
  "not a url",
  "chrome://extensions/",
  "chrome-extension://mhglniaepbokfgnpeennihlifandcgjh/popup.html",
  "file:///etc/passwd",
  "http://localhost:3000/dashboard",
  "http://127.0.0.1:8080/admin",
  "http://192.168.1.1/router",
  "http://10.0.0.5/internal",
  "http://box.local/status",
  "http://app.internal/secret",
  "http://node.ts.net/ui",
  "http://[::1]/local",
]) {
  assert.equal(reportableOrigin(blocked), "", blocked);
  assert.equal(reportIssueUrl({ url: blocked, version: "0.4.4", theme: "tokyo-night", mode: "dark" }), "", blocked);
  assert.equal(agentTunePrompt({ url: blocked, theme: "tokyo-night", mode: "dark" }), "", blocked);
}

const issueHref = reportIssueUrl({
  url: "https://app.example.com/secret/page?auth=xyz#top",
  version: "0.4.4",
  theme: "tokyo-night",
  mode: "dark",
});
const parsed = new URL(issueHref);
assert.equal(parsed.origin, "https://github.com");
assert.equal(parsed.pathname, "/badenpiland/omareader/issues/new");
assert.equal(parsed.searchParams.get("template"), "site-tuning.yml");
assert.equal(parsed.searchParams.get("title"), "Site tuning: app.example.com");
assert.equal(parsed.searchParams.get("site"), "https://app.example.com");
assert.equal(parsed.searchParams.get("theme"), "tokyo-night (dark)");
assert.equal(parsed.searchParams.get("version"), "v0.4.4");
assert.equal(issueHref.includes("secret"), false);
assert.equal(issueHref.includes("auth=xyz"), false);

const prompt = agentTunePrompt({
  url: "https://app.example.com/secret/page?auth=xyz",
  theme: "tokyo-night",
  mode: "dark",
});
assert.match(prompt, /https:\/\/app\.example\.com/);
assert.match(prompt, /tokyo-night \(dark\)/);
assert.match(prompt, /docs\/site-tuning\.md/);
assert.match(prompt, /scripts\/check-site-fix\.mjs https:\/\/app\.example\.com/);
assert.match(prompt, /src\/omareader-fixes\.config/);
assert.equal(prompt.includes("secret"), false);
assert.equal(prompt.includes("auth=xyz"), false);

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const popupHtml = readFileSync(join(root, "src/popup.html"), "utf8");
assert.match(popupHtml, /id="report-toggle"[^>]*hidden/);
assert.match(popupHtml, /id="report-panel"[^>]*hidden/);
assert.match(popupHtml, /id="report-agent"[^>]*>Fix with agent</);
assert.match(popupHtml, /id="report-issue"[^>]*>GitHub issue</);

console.log("report site links and agent prompt checked");
