// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { hueAnchors, MIN_CHROMA, nearestHue, spreadHue, spreadRgb, oklchToRgb, rgbToOklch, themeHues, tintHsl, tintRgb } from "../src/tint.js";
import { addNestedDeclarations, addThemeHues, keepClippedTextBackground, lightenClippedTextGradients } from "./proxy-source.mjs";
import { spreadsHues } from "../src/spread-sites.js";

const close = (a, b, eps = 1e-3) => assert.ok(Math.abs(a - b) < eps, `${a} vs ${b}`);

// OKLCH round trip.
for (const rgb of [[1, 0, 0], [0.2, 0.6, 0.3], [0.5, 0.5, 0.5], [0.1, 0.1, 0.9]]) {
  const back = oklchToRgb(rgbToOklch(rgb));
  rgb.forEach((c, i) => close(c, back[i]));
}
close(rgbToOklch([1, 1, 1]).L, 1);
assert.ok(rgbToOklch([0.5, 0.5, 0.5]).C < 1e-4);

// Tokyo Night's named colors. Grays in the list are dropped.
const tokyo = "f7768e,e0af68,9ece6a,449dab,7aa2f7,ad8ee6,8a8a8c";
const hues = themeHues(tokyo);
assert.equal(hues.length, 6);
assert.equal(themeHues(""), themeHues(""));
assert.deepEqual(themeHues("nope,#zzz"), []);

// A page blue lands on the theme blue's hue and keeps its lightness.
const pageBlue = [0.04, 0.41, 0.85];
const tinted = rgbToOklch(tintRgb(pageBlue, hues));
const blue = rgbToOklch([0x7a / 255, 0xa2 / 255, 0xf7 / 255]);
close(tinted.H, blue.H, 0.5);
close(tinted.L, rgbToOklch(pageBlue).L, 1e-3);
assert.equal(nearestHue(rgbToOklch([0.8, 0.1, 0.1]), hues).H, rgbToOklch([0xf7 / 255, 0x76 / 255, 0x8e / 255]).H);

// Grays and near grays are left alone.
const gray = [0.6, 0.6, 0.62];
assert.ok(rgbToOklch(gray).C < MIN_CHROMA);
assert.equal(tintRgb(gray, hues), gray);

// Dark Reader's HSL in and out. No hues, or a gray page color, changes nothing.
const hsl = { h: 212, s: 0.9, l: 0.45, a: 1 };
assert.equal(tintHsl(hsl, ""), hsl);
assert.equal(tintHsl(hsl, tokyo, { h: 0, s: 0, l: 0.2, a: 1 }), hsl);
const out = tintHsl(hsl, tokyo, hsl);
assert.notDeepEqual(out, hsl);
assert.equal(out.a, 1);
for (const key of ["h", "s", "l"]) {
  assert.ok(Number.isFinite(out[key]));
}
assert.equal(tintHsl({ ...hsl, a: 0.5 }, tokyo, hsl).a, 0.5);

// Spread mode. Google Calendar's colors that snap to one theme color stay apart.
const hexRgb = (hex) => [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
const hueOf = (rgb) => rgbToOklch(rgb).H;
const gap = (a, b) => {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
};
const anchors = hueAnchors(tokyo);
assert.equal(anchors.length, 6);
assert.equal(hueAnchors(tokyo), anchors);
// Tokyo Night has no orange, so its yellow stands for orange or yellow, whichever is closer.
assert.deepEqual(
  anchors.map((pair) => pair.to),
  hues,
);
const calendar = { tomato: "d50000", tangerine: "f4511e", cherry: "d81b60", peacock: "039be5", cobalt: "4285f4", blueberry: "3f51b5", sage: "33b679", basil: "0b8043" };
const snapped = Object.fromEntries(Object.entries(calendar).map(([name, hex]) => [name, hueOf(tintRgb(hexRgb(hex), hues))]));
const spread = Object.fromEntries(Object.entries(calendar).map(([name, hex]) => [name, hueOf(spreadRgb(hexRgb(hex), hues, anchors))]));
for (const [a, b] of [["tomato", "tangerine"], ["tomato", "cherry"], ["peacock", "cobalt"], ["peacock", "blueberry"], ["sage", "basil"]]) {
  assert.ok(gap(snapped[a], snapped[b]) < 1, `${a} and ${b} snap together`);
  assert.ok(gap(spread[a], spread[b]) > 5, `${a} and ${b} stay apart: ${spread[a]} vs ${spread[b]}`);
}
// A named hue still lands on the theme's own color, and lightness holds.
close(spreadHue(rgbToOklch([0, 0, 1]).H, anchors).H, rgbToOklch(hexRgb("7aa2f7")).H, 0.01);
close(spreadHue(rgbToOklch([1, 0, 0]).H, anchors).H, rgbToOklch(hexRgb("f7768e")).H, 0.01);
close(rgbToOklch(spreadRgb(hexRgb("039be5"), hues, anchors)).L, rgbToOklch(hexRgb("039be5")).L);
// Hues come out in the same order they went in.
let last = -1;
let turns = 0;
for (let h = 0; h < 360; h += 5) {
  const out = spreadHue(h, anchors).H;
  if (last >= 0 && out < last) {
    turns += 1;
  }
  last = out;
}
assert.ok(turns <= 1, "spread hues go round once");
// Too few colors, or colors out of order, have no anchors.
assert.equal(hueAnchors("f7768e"), null);
assert.equal(hueAnchors("f7768e,7aa2f7,9ece6a"), null, "out of order");
assert.equal(hueAnchors("7aa2f7,f7768e,9ece6a"), null, "a blue named red");
// Such a theme still keeps calendars apart. Greek Noir names an orange green
// and a sage blue; snapping made every Google Calendar green one sage.
{
  const greekNoir = "aeab94,f0913a,757864,f25623,7b837b,88a57d,f56e0f";
  const noirHues = themeHues(greekNoir);
  assert.equal(hueAnchors(greekNoir), null);
  const greens = ["33b679", "0b8043", "7cb342", "009688", "039be5", "4285f4"];
  const snappedGreens = greens.map((hex) => hueOf(tintRgb(hexRgb(hex), noirHues)));
  const spreadGreens = greens.map((hex) => hueOf(spreadRgb(hexRgb(hex), noirHues, null)));
  const spreadOf = (list) => Math.max(...list) - Math.min(...list);
  assert.ok(spreadOf(snappedGreens) < 1, "snapping puts them on one hue");
  assert.ok(spreadOf(spreadGreens) > 40, `spread keeps them apart: ${spreadGreens}`);
  // Each still moves toward the theme.
  greens.forEach((hex, index) => {
    const own = hueOf(hexRgb(hex));
    const target = snappedGreens[index];
    assert.ok(gap(spreadGreens[index], target) < gap(own, target), hex);
  });
  const sample = { h: 200, s: 0.97, l: 0.45, a: 1 };
  assert.notDeepEqual(tintHsl(sample, greekNoir, sample, "spread"), tintHsl(sample, greekNoir, sample));
}
assert.notDeepEqual(tintHsl({ h: 200, s: 0.97, l: 0.45, a: 1 }, tokyo, { h: 200, s: 0.97, l: 0.45, a: 1 }, "spread"),
  tintHsl({ h: 200, s: 0.97, l: 0.45, a: 1 }, tokyo, { h: 200, s: 0.97, l: 0.45, a: 1 }));
// Grays stay gray in spread mode too.
assert.equal(spreadRgb(gray, hues, anchors), gray);
assert.equal(spreadRgb(gray, hues, null), gray);

// Which pages spread.
for (const url of [
  "https://calendar.google.com/calendar/u/0/r/week",
  "https://outlook.live.com/calendar/0/view/week",
  "https://outlook.office.com/mail/",
  "https://calendar.proton.me/u/0/",
  "https://app.fastmail.com/calendar/",
  "https://app.hey.com/calendar/weeks",
  "https://www.icloud.com/calendar/",
  "https://cloud.example.org/index.php/apps/calendar/dayGridMonth/now",
  "https://example.org/apps/calendar",
  "https://CALENDAR.GOOGLE.COM./",
]) {
  assert.equal(spreadsHues(url), true, url);
}
for (const url of [
  "https://www.google.com/search?q=calendar",
  "https://mail.google.com/mail/u/0/",
  "https://app.hey.com/imbox",
  "https://www.icloud.com/notes/",
  "https://www.icloud.com/calendarx",
  "https://calendar.google.com.evil.example/",
  "https://example.org/apps/calendars",
  "file:///apps/calendar/",
  "not a url",
]) {
  assert.equal(spreadsHues(url), false, url);
}

// The build hook: once, with the hue list in the color cache key.
const darkReader = readFileSync(new URL("../node_modules/darkreader/darkreader.mjs", import.meta.url), "utf8");
const patched = addThemeHues(darkReader, "/x/tint.js");
assert.match(patched, /^import \{ tintHsl as omareaderTintHsl \} from "\/x\/tint\.js";/);
assert.match(patched, /const themeCacheKeys = \[\n {4}"omareaderHues",\n {4}"omareaderHueMode",/);
assert.equal(
  patched.split("omareaderTintHsl(modifyHSL(hsl, pole, anotherPole), theme.omareaderHues, hsl, theme.omareaderHueMode)").length,
  2,
);
assert.throws(() => addThemeHues("nothing here"), /themeCacheKeys was not found/);

// Declarations after a nested rule (CSSNestedDeclarations) reach Dark Reader
// as "&" inside their parent, so variables defined there get themed.
const nested = addNestedDeclarations(darkReader);
assert.equal(nested.split("rule = omareaderNestedDeclarations(rule);").length, 2);
assert.match(nested, /^const omareaderNestedRules = new WeakMap\(\);/);
assert.match(nested, /selectorText: "&"/);
assert.match(nested, /rule instanceof CSSNestedDeclarations/);
assert.throws(() => addNestedDeclarations("nothing here"), /iterateCSSRules loop was not found/);
{
  const helper = nested.slice(0, nested.indexOf("function omareaderNestedDeclarations") + 2000);
  const body = helper.slice(helper.indexOf("function omareaderNestedDeclarations"), helper.indexOf("\n}\n") + 2);
  class CSSNestedDeclarations {
    constructor(style, parentRule) {
      this.style = style;
      this.parentRule = parentRule;
      this.parentStyleSheet = null;
    }
  }
  const make = new Function("CSSNestedDeclarations", `const omareaderNestedRules = new WeakMap();\n${body}\nreturn omareaderNestedDeclarations;`);
  const wrap = make(CSSNestedDeclarations);
  const parent = { selectorText: ":root" };
  const decls = new CSSNestedDeclarations({ cssText: "--color-border: red;" }, parent);
  const wrapped = wrap(decls);
  assert.equal(wrapped.selectorText, "&");
  assert.equal(wrapped.parentRule, parent);
  assert.equal(wrapped.cssText, "& { --color-border: red; }");
  assert.equal(wrap(decls), wrapped, "the same wrapper each time, so Dark Reader's caches hold");
  assert.equal(wrap(parent), parent, "style rules pass through");
}

// A <link> rule whose background can't be read keeps the page's own background
// when it clips to text (gradient text), instead of turning white with no image.
const clipped = keepClippedTextBackground(darkReader);
assert.equal(clipped.split('} else if (shorthand === "background" && !omareaderClipsText(style)) {').length, 2);
assert.equal(clipped.split('iterate("background-color", "#ffffff");').length, 2);
assert.throws(() => keepClippedTextBackground("nothing here"), /empty background fallback was not found once/);
{
  const body = clipped.slice(0, clipped.indexOf("\n}\n") + 2);
  const clipsText = new Function(`${body}\nreturn omareaderClipsText;`)();
  const style = (values) => ({ getPropertyValue: (name) => values[name] || "" });
  assert.equal(clipsText(style({ "background-clip": "text" })), true);
  assert.equal(clipsText(style({ "-webkit-background-clip": "text" })), true);
  assert.equal(clipsText(style({ "background-clip": "border-box, text" })), true);
  assert.equal(clipsText(style({ "background-clip": "padding-box" })), false);
  assert.equal(clipsText(style({})), false);
}

// Gradient text: a clipped gradient's colors are adjusted as text colors.
const lightened = lightenClippedTextGradients(clipped);
assert.match(lightened, /function modifyGradientColor\(rgb, theme, omareaderText = false\) \{\r?\n {4}return omareaderText \? modifyForegroundColor\(rgb, theme\) : modifyBackgroundColor\(rgb, theme\);/);
assert.equal(lightened.split("modifyGradientColor(rgb, theme, omareaderText)").length, 4);
assert.match(lightened, /pushFilter = null,\r?\n {4}omareaderText = false\r?\n\) \{/);
assert.match(lightened, /isCancelled,\r?\n {12}pushFilter,\r?\n {12}Boolean\(rule\.style\) && omareaderClipsText\(rule\.style\)\r?\n {8}\);/);
assert.equal(lightened.split("getBgImageModifier(").length, darkReader.split("getBgImageModifier(").length);
assert.throws(() => lightenClippedTextGradients(darkReader), /omareaderClipsText\(\) is missing/);
assert.throws(() => lightenClippedTextGradients(`function omareaderClipsText(){}`), /was not found/);
const content = readFileSync(new URL("../src/content.js", import.meta.url), "utf8");
assert.match(content, /omareaderHues: \(palette\.hues \|\| \[\]\)/);
assert.match(content, /omareaderHueMode: spreadsHues\(location\.href\) \? "spread" : ""/);
console.log("theme hues tint page colors");
