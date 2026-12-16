# Notes for Claude

## Commits and pull requests

- Keep the `Co-Authored-By: Claude …` line on commits and the "Generated with Claude Code" footer on pull requests.
- Don't link Claude sessions or project threads. Leave out `Claude-Session:` lines and any `claude.ai/code/session_…` or `claude.ai/code/project/…` URL in commit messages, pull request titles and descriptions, and comments.
- Before your first commit in a fresh clone, run `git config core.hooksPath .githooks`. The `commit-msg` hook there removes `Claude-Session:` lines and session links that slip through.

## Site tuning

- Follow [docs/site-tuning.md](docs/site-tuning.md) when fixing how a website looks in Omareader.
- Add overrides only in `src/omareader-fixes.config` (never edit `vendor/darkreader/dynamic-theme-fixes.config`), and inspect existing rules with `node scripts/check-site-fix.mjs <url>`.
