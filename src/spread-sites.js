// SPDX-License-Identifier: MIT
// Sites where colors tell things apart, such as one calendar from another.
// Snapping every page hue to the nearest theme color would make a calendar's
// tomato, flamingo and tangerine the same red, so on these sites tint.js
// spreads page hues between the theme's colors instead.

// Hostnames, matched exactly, with an optional path the page must be under.
const SPREAD_SITES = [
  { host: "calendar.google.com" },
  { host: "outlook.live.com" },
  { host: "outlook.office.com" },
  { host: "outlook.office365.com" },
  { host: "outlook.cloud.microsoft" },
  { host: "calendar.proton.me" },
  { host: "app.fastmail.com" },
  { host: "www.fastmail.com" },
  { host: "calendar.yahoo.com" },
  { host: "calendar.zoho.com" },
  { host: "calendar.zoho.eu" },
  { host: "calendar.zoho.in" },
  { host: "calendar.zoho.com.au" },
  { host: "calendar.notion.so" },
  { host: "app.tuta.com", path: "/calendar" },
  { host: "app.hey.com", path: "/calendar" },
  { host: "www.icloud.com", path: "/calendar" },
];

// Nextcloud's calendar can live on any host, under any folder, with or
// without index.php: /apps/calendar, /cloud/index.php/apps/calendar/...
const NEXTCLOUD_CALENDAR = /\/apps\/calendar(\/|$)/;

const under = (pathname, prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`);

export function spreadsHues(href) {
  let url;
  try {
    url = new URL(href);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    return false;
  }
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  const path = url.pathname.toLowerCase();
  if (NEXTCLOUD_CALENDAR.test(path)) {
    return true;
  }
  return SPREAD_SITES.some((site) => site.host === host && (!site.path || under(path, site.path)));
}
