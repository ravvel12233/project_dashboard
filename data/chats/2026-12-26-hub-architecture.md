---
id: "chat_20261226_arch"
type: "ai_chat"
title: "Project Dashboard Architecture & 6-Step Plan"
project: "project_dashboard"
status: "executed"
tags: ["architecture", "plan", "tapdeck"]
updated: "2026-12-26"
summary: "Core design decisions: TapDeck as Personal Life OS (untouched code), Project Dashboard as 100% GitHub-powered work hub, Supabase Space bridge, 1-hour GitHub App sessions, and Antigravity-style Code Conversations."
---

# Project Dashboard — Architecture Blueprint

## Locked System Boundaries
- **TapDeck = Personal Life OS** (phone daily driver, calendar, habits, voice-to-text). **Zero code changes to TapDeck.**
- **Project Dashboard = Work-Only Hub on GitHub** (all GitHub projects including TapDeck, work tasks & reminders, work ideas, and AI/code conversations).

## Data Architecture (`100% GitHub-Powered`)
- `data/projects.json` — Curated pins, statuses, notes & live URLs merged automatically with the GitHub REST API (supports both public & private repos when connected).
- `data/tasks.json` — Single home for work tasks, reminders (`dateKey` + `dueHour`), and ideas using TapDeck-compatible fields (`rem_*`, `priority`, `updatedAt`).
- `data/chats/*.md` — Individual UTF-8 Markdown conversations with YAML frontmatter, auto-indexed on push via `.github/workflows/sync-chats-index.yml`.

## Zero-Code TapDeck Bridge (Supabase)
1. Create a Space named **`Project Dashboard`** inside TapDeck's existing UI and add a 1-tap Website Action Block pointing to `?importTapDeck=1`.
2. Project Dashboard signs in to your existing TapDeck Supabase database (`sync_records` + `tapdeck_sync_push` RPC), reads **only** that Space, lets you select notes/ideas, and commits them to GitHub.
3. Push items back from Project Dashboard → TapDeck via `tapdeck_sync_push` or 1-click `tapdeck-actions` JSON copy.
