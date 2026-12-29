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
     "privateKeyPath": "C:\\Users\\<YOUR_USER>\\.secrets\\gh-hub-app\\private-key.pem",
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

## 2. Auto-Uploading AI Conversations & Plan Execution

- **Central AI Conversations Repo (`ravvel12233/ai-conversations-UI`):** All synced Antigravity conversations, global skills, global rules, and per-chat artifacts live in `ai-conversations-UI`. Any push to `projects/**` or `_global/**` triggers `.github/workflows/rebuild-index.yml`, which automatically updates root `index.json`.
- **Incremental Local Antigravity Sync:** Inside `ai-conversations-UI`, run `node scripts/sync-all-antigravity-chats.mjs --dry-run` to preview new/updated chats, and `node scripts/sync-all-antigravity-chats.mjs` to incrementally export only changed conversations.
- **Plan Execution & Cloud CI from Project Dashboard:** Inside **AI Conversations**, you can chat live via OpenRouter, edit code onto `ai/<slug>` preview branches, run sandboxed GitHub Actions CI (`ai-ci-runner.yml` / `verify-ui.yml`), inspect diffs, and merge PRs with 1 tap — or copy an Antigravity prompt / dispatch a custom workflow from Settings → Automation.
