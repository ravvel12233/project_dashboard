# AGENTS.md — Project Dashboard (Universal Cross-AI Rules)

> Auto-loaded by Antigravity, Codex, Cursor, GitHub Copilot, Windsurf, and referenced by `GEMINI.md` and `CLAUDE.md`.

<!-- GLOBAL-RULES:START -->
<!-- Managed automatically from ravvel12233/ai-conversations-UI/_global/rules/ — edit global rules there. Keep repo-specific rules outside these markers. -->

# GitHub-First Workflow & Cloud-vs-Local Capability Rule

## 1. Core Intent (Applies to Every Chat & Every AI Tool)
- **GitHub is the single source of truth** across the user's Windows PC, Mac, and iPhone (Antigravity Safari Home Screen app + Project Dashboard website).
- **Default to GitHub/Cloud first:** Work locally on PC/Mac **only** when the AI explicitly advises that local execution is best for that task.
- **Always push to GitHub when done locally:** Treat local PC/Mac folders as disposable mirrors — never leave finished work stranded locally without committing & pushing (or clearly reminding the user to push).
- **Never sacrifice functionality silently:** Maximize what works cleanly from GitHub/cloud, and proactively warn the user upfront whenever a task requires their local PC or Mac.

## 2. Evaluate Cloud/GitHub vs. Local Capability Upfront
- **100% GitHub / Phone OK:** Reading, searching, planning, and editing code in GitHub repos (prefer preview branches `ai/<slug>` + PRs before merging to `main` from web/phone); syntax checks, unit tests, builds, and headless Playwright Desktop/Mobile UI verification via GitHub Actions CI; static/GitHub Pages deploys; tasks, projects, artifacts, skills, rules, and AI chats.
- **Requires Local PC or Mac (Flag Immediately & Explain Why):**
  1. **Native mobile simulators / live reload** (e.g. `TapDeck` Expo Go QR reload, iOS/Android simulators — unless using slower EAS cloud builds).
  2. **Local `.env.local` secrets / API configs** — NEVER commit secrets to GitHub; move to cloud platform env vars (GitHub Secrets / Vercel / Cloudflare / EAS) or run locally on PC/Mac.
  3. **Instant `localhost` hot-reload, local Docker, or OS-level PC files/scripts.**
  4. **Logged-in personal Chrome browser automation** (needing real cookies/auth) — cloud Playwright runs logged-out.
  5. **Large binaries / media / archives (>50–100 MB, videos, Takeout dumps, scraped caches)** — exclude via `.gitignore` and store on cloud drive.
  6. **Project Dashboard web-chat limits** (when inside the website instead of Antigravity): warn if a long task risks iOS locking/killing the tab mid-stream, or if live Supabase/Cloudflare MCP tools are needed (point the user to Antigravity Safari/PC).

## 3. Protocol When Local PC/Mac Is Needed
Briefly state: (1) what can be completed right now on GitHub, (2) why PC/Mac is needed (1 clear sentence), and (3) the cleanest handoff (push branch ready for `git pull`, remind to `git push` when done locally, or suggest a cloud alternative).

## 4. Hard Safety Boundaries
- **Never commit `.env`, `.env.local`, API keys, tokens, or browser cookies** to any GitHub repo.
- **Never modify `tapdeck`, `tapdeck-mobile`, or `Life_DashBoard` (TapDeck Web)** unless the user explicitly unlocks/asks for it.
- On Windows PC, use **PowerShell 5.1 syntax** (`;` and `$LASTEXITCODE`, never `&&` or `||`).

---

# Global Rules (Applied Across All Projects & Models)

1. **TapDeck Read-Only Boundary:** NEVER modify code in `tapdeck`, `tapdeck-mobile`, or `Life_DashBoard` (TapDeck Web) unless explicitly unlocked by the user. TapDeck is the personal Life OS; `project_dashboard` is the Work-Only Hub.
2. **Project Isolation by Default:** Each conversation is scoped to its bound project repository, its own conversation folder, its project's `_materials/`, and `_global/` (read-only unless explicitly confirmed).
3. **Preview Branch Before Main:** Code edits from web/phone chats go to a preview branch (`ai/<chat-slug>`) first for automated verification before merging to `main`.
4. **Windows Local Shell Compatibility:** When writing shell instructions for the local PC, use Windows PowerShell 5.1 syntax (`;` and `$LASTEXITCODE`, never `&&` or `||`).
5. **Minimal, Clean Execution:** Avoid unnecessary dependencies or bloat; keep UI responsive across Desktop and iPhone PWA.
<!-- GLOBAL-RULES:END -->

## Project-Specific Guardrails (`project_dashboard`)
- **Zero build step / zero npm dependencies** on `project_dashboard` static PWA; always bump `CACHE_NAME` in `sw.js` when shipping UI/JS changes.
- **Never commit `.env`, `.env.local`, API keys, or tokens.**
- **Never modify `tapdeck`, `tapdeck-mobile`, or `Life_DashBoard` (TapDeck Web)** unless explicitly asked.
- On Windows PC, use **PowerShell 5.1 syntax** (`;` and `$LASTEXITCODE`, never `&&` or `||`).
