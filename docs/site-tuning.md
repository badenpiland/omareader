# Site Tuning Guide (Humans & Coding Agents)

Use this guide when a website is hard to read with Omareader and needs a targeted fix.

## Rules

1. **Only edit `src/omareader-fixes.config`** — never edit `vendor/darkreader/dynamic-theme-fixes.config`. Omareader layers `src/omareader-fixes.config` on top of Dark Reader's bundled list so your overrides always win and future Dark Reader updates never clobber them.
2. **Comment every block** — put a `#` comment directly above each domain block explaining the issue (and linking the GitHub issue number if there is one).
3. **Use semantic selectors** — prefer HTML tags, ARIA roles/attributes, `data-*` attributes, and stable IDs/classes. Avoid brittle hashed class names (such as `.css-1a2b3c` or `.sc-xyz`) and avoid broad universal overrides (`* { ... }`, `body * { ... }`).
4. **No external fetches** — never add remote `url(...)`, `@import`, or non-`data:` `image-set(...)` rules. CI rejects them automatically.
5. **No private data** — never include private paths, query tokens, account IDs, or personal screenshots in commits or pull requests.

## Workflow

### 1. Inspect what Omareader currently applies

```bash
node scripts/check-site-fix.mjs https://example.com
```

This validates both config files and prints:
- `hueMode`: whether the site uses `"spread"` or `"snap"` tinting ([src/spread-sites.js](../src/spread-sites.js))
- `darkReaderMatch`: rules already coming from Dark Reader's bundled list
- `omareaderOverride`: any existing override in `src/omareader-fixes.config`
- `merged`: the exact fix sent to the page

### 2. Add a minimal override in `src/omareader-fixes.config`

Separate blocks with `================================` and use only the supported Dark Reader commands (`INVERT`, `CSS`, `IGNORE INLINE STYLE`, `IGNORE IMAGE ANALYSIS`, `IGNORE CSS URL`):

```text
# Issue #34: keep dark sidebar borders visible
example.com

CSS
aside[aria-label="Navigation"] {
    border-color: var(--darkreader-border-000000, currentColor);
}
```

### 3. Validate and build locally

```bash
npm test
npm run lint
npm run build
```

### 4. Visual verification (required before merging)

Before opening a pull request (or mark the PR as a **draft** if not visually verified), verify `dist/` on the real desktop in both dark and light Omarchy themes (if applicable) and confirm other pages on the same domain still look clean.

#### Option A: Temporary browser profile (recommended, especially for coding agents)

Because `src/manifest.json` pins Omareader's extension key, an unpacked `dist/` keeps the production extension ID (`mhglniaepbokfgnpeennihlifandcgjh`) and connects directly to the installed native host inside a clean temporary profile:

```bash
PROFILE="$(mktemp -d)"
HOST="$HOME/.local/share/omareader/omareader-host"
[ -x "$HOST" ] || HOST="/usr/lib/omareader/omareader-host"

mkdir -p "$PROFILE/NativeMessagingHosts"
cat > "$PROFILE/NativeMessagingHosts/com.bhp.omareader.json" <<EOF
{
  "name": "com.bhp.omareader",
  "description": "Omareader Omarchy theme host",
  "path": "$HOST",
  "type": "stdio",
  "allowed_origins": ["chrome-extension://mhglniaepbokfgnpeennihlifandcgjh/"]
}
EOF

# Prefer a Chromium-based browser that honors --load-extension:
# chromium, brave, brave-origin, helium-browser, or microsoft-edge-stable
chromium \
  --user-data-dir="$PROFILE" \
  --load-extension="$PWD/dist" \
  --no-first-run \
  --no-default-browser-check \
  --new-window "https://example.com/path/"
```

Leave the browser window open until visual inspection is complete, then close it and remove the temporary profile:

```bash
rm -rf "$PROFILE"
```

#### Option B: Manual load in `chrome://extensions` (fallback for branded Google Chrome)

Branded Google Chrome (`google-chrome-stable`) ignores `--load-extension`. If none of the browsers above are installed:

1. Open `chrome://extensions`, enable **Developer mode**, temporarily toggle off the installed Omareader copy, and click **Load unpacked** → select `dist/`.
2. Reload the affected site to visually inspect it, then remove the unpacked copy and re-enable the installed Omareader copy when done.

> **Security note:** Never launch Chrome with `--remote-allow-origins=*` to side-load an unpacked extension — that flag allows any webpage to connect to Chrome DevTools.

### 5. Open a pull request against `main`

Include in the PR description:
- The site origin (for example `https://example.com`)
- Active Omarchy theme and light/dark mode tested
- A 1–2 sentence plain-English explanation of what was unreadable and what the rule changes
- Confirmation that `npm test` and `npm run lint` passed and whether it was visually verified in a browser
