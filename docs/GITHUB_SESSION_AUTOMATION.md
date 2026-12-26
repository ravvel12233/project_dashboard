# Temporary GitHub Session Push Automation & AI Chat Sync Guide

This guide covers **Step 5** (1-hour auto-expiring GitHub App sessions so Antigravity never holds persistent background credentials) and **Step 6** (auto-indexing AI chats and connecting a local plan execution runner).

---

## 1. Personal GitHub App (1-Hour Auto-Expiring Tokens)

1. Open **GitHub → Settings → Developer settings → GitHub Apps → New GitHub App**:
   - **Name:** `ravvel-project-dashboard-session` (any unique name)
   - **Homepage URL:** `https://ravvel12233.github.io/project_dashboard/`
   - **Webhook:** Uncheck *Active*
   - **Repository permissions:**
     - **Contents:** `Read and write`
     - **Metadata:** `Read-only`
     - Leave everything else **No access**.
   - **Where can this GitHub App be installed?** `Only on this account`
2. Click **Create GitHub App**, note your **App ID**, then click **Generate a private key** (downloads a `.pem` file).
3. Click **Install App** → choose **Only select repositories** → pick **`project_dashboard`**. Copy the **Installation ID** from the URL (`.../installations/<INSTALLATION_ID>`).
4. Move the `.pem` key **outside this workspace** into `%USERPROFILE%\.secrets\gh-hub-app\private-key.pem` and create `%USERPROFILE%\.secrets\gh-hub-app\config.json`:
   ```json
   {
     "appId": "YOUR_APP_ID",
     "installationId": "YOUR_INSTALLATION_ID",
     "privateKeyPath": "C:\\Users\\רווה\\.secrets\\gh-hub-app\\private-key.pem",
     "repoOwner": "ravvel12233",
     "repoName": "project_dashboard"
   }
   ```
5. **Lock Antigravity out of `.secrets` & gate pushes:** Copy the rules from `scripts/antigravity-permissions.example.json` into your Antigravity Settings → Permissions (**Deny** on `.secrets`, **Ask** on `git push` / `gh` write commands).

### Daily Session Flow
```powershell
# Before starting a work session (mints a 1-hour auto-expiring ghs_ token):
.\scripts\start-gh-session.ps1

# When finished (immediately revokes token on GitHub + clears local helper):
.\scripts\end-gh-session.ps1
```
Even if you forget to run `end-gh-session.ps1`, GitHub automatically invalidates the token after 60 minutes.

---

## 2. Auto-Uploading AI Conversations & Plan Execution (Step 6)

- **Automatic Indexing on GitHub:** Any `.md` file pushed or uploaded into `data/chats/` triggers `.github/workflows/sync-chats-index.yml`, which parses YAML frontmatter and updates `data/chats/index.json` automatically.
- **Local Batch Sync:** Run `.\scripts\sync-ai-chats.ps1 -SourceDir "C:\path\to\exported-chats" -DefaultProject "project_dashboard"` to wrap raw Markdown chats in YAML frontmatter and rebuild `data/chats/index.json`.
- **Plan Execution from Project Dashboard:** Inside **Code Conversations**, every conversation has 3 execution actions:
  1. **Copy Antigravity Prompt** — bundles repo context, linked open tasks, and plan steps into a ready-to-paste prompt.
  2. **Run GitHub Workflow** — dispatches `sync-chats-index.yml` (or any custom workflow configured in Settings → Automation) via GitHub REST `workflow_dispatch`.
  3. **Send to Local Runner** — POSTs `{ chat, prompt }` JSON to your optional local webhook (e.g., a small Antigravity Python SDK listener at `http://127.0.0.1:4100/execute`).
