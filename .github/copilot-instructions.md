# AGENTS.md — Project Dashboard (Universal Cross-AI Rules)

> Auto-loaded by Antigravity, Codex, Cursor, GitHub Copilot, Windsurf, and referenced by `GEMINI.md` and `CLAUDE.md`.

## 1. GitHub-First Workflow (Single Source of Truth)
- **GitHub is the single source of truth** across Windows PC, Mac, and iPhone (Antigravity Safari Home Screen app + Project Dashboard).
- **Default to GitHub/Cloud first:** The user only switches to a local PC/Mac when the AI explicitly advises that local execution is best for that task.
- **Always push to GitHub when done locally:** Treat local PC/Mac folders as disposable mirrors — never leave finished changes stranded locally without committing and pushing (or clearly reminding the user to push).

## 2. Proactive Cloud-vs-Local Capability Check
Before starting any task (or as soon as a limit appears), evaluate whether it works **100% from GitHub/Cloud** or **requires local PC/Mac** — never sacrifice functionality silently:
- **100% GitHub/Cloud OK:** Code search/reads/edits, preview branches (`ai/<slug>`) & PRs, GitHub Actions CI (`syntax`, `npm-test`, `npm-build`, headless Playwright Desktop/Mobile UI verification), GitHub Pages deploys, tasks, projects, artifacts, and AI chats.
- **Requires PC/Mac (flag immediately & guide the user):**
  - Native mobile live reload/simulators (`TapDeck` Expo Go QR preview — unless using slower EAS cloud builds).
  - Local `.env.local` secrets (never commit secrets to GitHub; guide to platform env vars or local PC/Mac).
  - Instant `localhost` hot-reload, local Docker, OS-level local scripts/files, or logged-in personal Chrome sessions.
  - Large media/archives (>50–100 MB, videos, Takeout dumps, scraped caches) — exclude via `.gitignore` and use cloud drive storage.
  - Inside Project Dashboard web chat (instead of Antigravity): warn about iOS screen-lock killing long streams and unavailable live Supabase/Cloudflare MCP tools.
- **When PC/Mac is needed:** State (1) what can be completed right now on GitHub, (2) why PC/Mac is needed, and (3) the cleanest handoff (push branch for `git pull`, then push back to GitHub when finished locally).

## 3. Repository Guardrails (`project_dashboard`)
- **Zero build step / zero npm dependencies** on `project_dashboard` static PWA; always bump `CACHE_NAME` in `sw.js` when shipping UI/JS changes.
- **Never commit `.env`, `.env.local`, API keys, or tokens.**
- **Never modify `tapdeck`, `tapdeck-mobile`, or `Life_DashBoard` (TapDeck Web)** unless explicitly asked.
- On Windows PC, use **PowerShell 5.1 syntax** (`;` and `$LASTEXITCODE`, never `&&` or `||`).
