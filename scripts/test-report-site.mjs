import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { agentTunePrompt, reportableAgentUrl, reportableOrigin, reportIssueUrl } from "../src/report-site.js";

// Public URLs reduce to origin only for GitHub issues: no path, query, hash, or userinfo.
assert.equal(
  reportableOrigin("https://user:secret@example.com/private/doc/123?token=abc#section"),
  "https://example.com",
);
assert.equal(reportableOrigin("http://news.example.org:8080/item?id=1"), "http://news.example.org:8080");
assert.equal(
  reportableOrigin("https://maxileutschafft.github.io/WatchYourStep/?token=secret#hash"),
  "https://maxileutschafft.github.io",
);

// Local agent URLs preserve origin + pathname while stripping userinfo, query, and hash.
assert.equal(
  reportableAgentUrl("https://maxileutschafft.github.io/WatchYourStep/?token=secret#hash"),
  "https://maxileutschafft.github.io/WatchYourStep/",
);
assert.equal(
  reportableAgentUrl("https://user:secret@example.com/docs/page?token=abc#section"),
  "https://example.com/docs/page",
);
assert.equal(reportableAgentUrl("http://news.example.org:8080/item?id=1"), "http://news.example.org:8080/item");
assert.equal(reportableAgentUrl("https://example.com"), "https://example.com/");

// Browser pages, local/private hosts, and invalid URLs are hidden for both helpers.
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
  assert.equal(reportableAgentUrl(blocked), "", blocked);
  assert.equal(reportIssueUrl({ url: blocked, version: "0.4.4", theme: "tokyo-night", mode: "dark" }), "", blocked);
  assert.equal(agentTunePrompt({ url: blocked, theme: "tokyo-night", mode: "dark" }), "", blocked);
}

// GitHub issue links stay strictly origin-only.
const issueHref = reportIssueUrl({
  url: "https://maxileutschafft.github.io/WatchYourStep/?auth=xyz#top",
  version: "0.5.0",
  theme: "tokyo-night",
  mode: "dark",
});
const parsed = new URL(issueHref);
assert.equal(parsed.origin, "https://github.com");
assert.equal(parsed.pathname, "/badenpiland/omareader/issues/new");
assert.equal(parsed.searchParams.get("template"), "site-tuning.yml");
assert.equal(parsed.searchParams.get("title"), "Site tuning: maxileutschafft.github.io");
assert.equal(parsed.searchParams.get("site"), "https://maxileutschafft.github.io");
assert.equal(parsed.searchParams.get("theme"), "tokyo-night (dark)");
assert.equal(parsed.searchParams.get("version"), "v0.5.0");
assert.equal(issueHref.includes("WatchYourStep"), false);
assert.equal(issueHref.includes("auth=xyz"), false);

// Local agent prompt keeps origin + pathname, strips query/fragment/userinfo,
// includes temp-profile preview instructions, and avoids unsafe flags or personal paths.
const prompt = agentTunePrompt({
  url: "https://user:secretpass@maxileutschafft.github.io/WatchYourStep/?token=secret#diagram",
  theme: "tokyo-night",
  mode: "dark",
});
assert.match(prompt, /https:\/\/maxileutschafft\.github\.io\/WatchYourStep\//);
assert.match(prompt, /tokyo-night \(dark\)/);
assert.match(prompt, /docs\/site-tuning\.md/);
assert.match(prompt, /scripts\/check-site-fix\.mjs https:\/\/maxileutschafft\.github\.io\/WatchYourStep\//);
assert.match(prompt, /src\/omareader-fixes\.config/);
assert.match(prompt, /mktemp -d/);
assert.match(prompt, /NativeMessagingHosts\/com\.bhp\.omareader\.json/);
assert.match(prompt, /\$HOME\/\.local\/share\/omareader\/omareader-host/);
assert.match(prompt, /\/usr\/lib\/omareader\/omareader-host/);
assert.match(prompt, /chrome-extension:\/\/mhglniaepbokfgnpeennihlifandcgjh\//);
assert.match(prompt, /--user-data-dir/);
assert.match(prompt, /--load-extension/);
assert.match(prompt, /chrome:\/\/extensions/);
assert.equal(prompt.includes("secretpass"), false);
assert.equal(prompt.includes("token=secret"), false);
assert.equal(prompt.includes("#diagram"), false);
assert.equal(prompt.includes("--remote-allow-origins"), false);
assert.equal(prompt.includes("/home/"), false);

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const popupHtml = readFileSync(join(root, "src/popup.html"), "utf8");
assert.match(popupHtml, /id="report-toggle"[^>]*hidden/);
assert.match(popupHtml, /id="report-panel"[^>]*hidden/);
assert.match(popupHtml, /id="report-agent"[^>]*>Fix with agent</);
assert.match(popupHtml, /id="report-issue"[^>]*>GitHub issue</);

console.log("report site links and agent prompt checked");
