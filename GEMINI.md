---
description: Project Dashboard workspace & GitHub-first workflow rule (auto-loaded by Antigravity on PC, Mac, and Cloud/Safari).
---

# GEMINI.md — Project Dashboard

Follow all universal GitHub-first workflow, cloud-vs-local capability, and repository guardrails in [AGENTS.md](./AGENTS.md):

- **GitHub is the single source of truth** across Windows PC, Mac, and iPhone (Antigravity Safari app + Project Dashboard). Work locally only when the AI explicitly advises it is best locally, and always push finished work back to GitHub when done.
- **Proactive Cloud-vs-Local Check:** Never sacrifice functionality silently — flag immediately when a task needs PC/Mac (native mobile simulators, `.env.local` secrets, instant `localhost` hot-reload, Docker, logged-in personal Chrome, >50–100 MB media, or live MCP/background runs if inside web chat), explain what can be done on GitHub now, and give the cleanest handoff.
- **Hard Guardrails:**
  - **NEVER modify `tapdeck`, `tapdeck-mobile`, or `Life_DashBoard` (TapDeck Web)** unless explicitly asked.
  - **NEVER commit `.env`, `.env.local`, API keys, or tokens.**
  - **Zero build step / zero npm dependencies** on `project_dashboard` static PWA; always bump `CACHE_NAME` in `sw.js` when shipping UI/JS changes.
  - On Windows PC, use **PowerShell 5.1 syntax** (`;` and `$LASTEXITCODE`, never `&&` or `||`).
