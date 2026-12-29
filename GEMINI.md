---
description: Project Dashboard workspace & GitHub-first workflow rule (auto-loaded by Antigravity on PC, Mac, and Cloud/Safari).
---

# Project Dashboard — GitHub-First Workflow & Cloud-vs-Local Rule

- **GitHub is the single source of truth** across the user's Windows PC, Mac, and iPhone (Antigravity Safari app + Project Dashboard). Always push finished changes cleanly so switching devices never causes version confusion.
- **Proactive Cloud-vs-Local Check:** Before starting a task (or as soon as a limit appears), evaluate whether it works **100% from GitHub/Cloud (phone/Safari)** or **requires a local PC/Mac** — never sacrifice functionality silently.
  - **100% GitHub/Cloud OK:** Code search/reads/edits, preview branches & PRs, GitHub Actions CI (`syntax`, `npm-test`, `npm-build`, headless Playwright Desktop/Mobile UI verification), GitHub Pages deploys, tasks, projects, artifacts, and AI chats.
  - **Requires PC/Mac (flag immediately & guide the user):**
    - Native mobile live reload/simulators (`TapDeck` Expo Go QR preview — unless using slower EAS cloud builds).
    - Local `.env.local` secrets (never commit secrets to GitHub; guide to platform env vars or local PC/Mac).
    - Instant `localhost` hot-reload, Docker, OS-level local scripts/files, or logged-in personal Chrome sessions.
    - Large media/archives (>50–100 MB) — exclude via `.gitignore` and use cloud drive storage.
    - If inside the Project Dashboard web chat instead of Antigravity: warn about iOS screen-lock killing long streams and unavailable live Supabase/Cloudflare MCP tools.
- **When PC/Mac is needed:** Clearly state (1) what can be completed right now on GitHub, (2) what needs PC/Mac and why, and (3) the cleanest handoff (e.g., push to a branch ready for `git pull`, or offer a cloud alternative).
- **Hard Guardrails:**
  - **NEVER modify `tapdeck` or `tapdeck-mobile`** unless explicitly asked.
  - **Zero build step / zero npm dependencies** on `project_dashboard` static PWA; always bump `CACHE_NAME` in `sw.js` when shipping UI/JS changes.
  - On Windows PC, use **PowerShell 5.1 syntax** (`;` and `$LASTEXITCODE`, never `&&` or `||`).
