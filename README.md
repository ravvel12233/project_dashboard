> [!IMPORTANT]
> **Archived on 2027-01-01.** Work tasks moved to TapDeck ("Work Spaces"); global rules and skills moved to [ravvel12233/agent-config](https://github.com/ravvel12233/agent-config). This repo is read-only.

# Project Dashboard — Work Hub

100% GitHub-powered, zero-dependency personal work dashboard (Circle Home layout × Homepage dark frosted-glass aesthetic) built for **Desktop + Mobile PWA**.

- **TapDeck = Personal Life OS** (code strictly untouched)
- **Project Dashboard = Work-Only Hub** (all GitHub projects including TapDeck, work tasks, work ideas, and AI conversations)

---

## Quick Launch (GitHub Pages — 2 Minutes)

1. Initialize and push this folder to `https://github.com/ravvel12233/project_dashboard`:
   ```powershell
   git init
   git branch -M main
   git add .
   git commit -m "Initial Project Dashboard Work Hub"
   git remote add origin https://github.com/ravvel12233/project_dashboard.git
   git push -u origin main
   ```
2. On GitHub → **Settings → Pages** → Source: **Deploy from a branch** → Branch: **`main` / `(root)`** → **Save**.
3. Open `https://ravvel12233.github.io/project_dashboard/` on desktop and phone (**Share → Add to Home Screen** on iOS / **Install App** on Android).
4. **Enable Live Phone/Desktop Commits, Private Repos & Cloud CI (Zero Backend):**
   - Create a GitHub Fine-Grained PAT scoped to **All repositories** with **Contents: Read & Write**, **Pull requests: Read & Write**, **Actions: Read & Write**, and **Administration: Read & Write** (needed only if creating new GitHub repos from the dashboard).
   - Open **Settings → GitHub Sync** inside the dashboard and paste your PAT (stored strictly on your device in `localStorage` or tab-only `sessionStorage`).

---

## Zero-Code TapDeck Space Bridge (Supabase)

Zero changes to TapDeck code required:
1. Inside TapDeck's existing UI, create a Space named **`Project Dashboard`** for dropping quick phone/voice work notes & ideas.
2. Add a standard Website Action Block on TapDeck pointing to:
   `https://ravvel12233.github.io/project_dashboard/?importTapDeck=1`
3. In Project Dashboard → **Settings → TapDeck Bridge (Supabase)**, paste your TapDeck `SUPABASE_URL` & `SUPABASE_ANON_KEY` and sign in with your TapDeck Email 6-digit OTP (or password).
4. Click **Pull TapDeck Space** to checkbox-select notes/ideas from that Space and commit them straight to GitHub — or click **↗** on any task in Project Dashboard to push it back to TapDeck.

---

## Local Preview

```powershell
python -m http.server 8080
```
Then open `http://localhost:8080`.

For temporary 1-hour GitHub App session pushes and AI chat auto-indexing, see [docs/GITHUB_SESSION_AUTOMATION.md](./docs/GITHUB_SESSION_AUTOMATION.md).
