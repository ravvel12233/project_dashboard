<#
.SYNOPSIS
  Optional Step 6 helper: copies Markdown AI conversations from a local folder into data/chats/
  (adding TapDeck/Hub YAML frontmatter if missing) and rebuilds data/chats/index.json.
#>
[CmdletBinding()]
param(
  [string]$SourceDir = "",
  [string]$DefaultProject = "project_dashboard"
)

$ErrorActionPreference = "Stop"
$repoRoot = Split-Path -Parent $PSScriptRoot
$chatsDir = Join-Path $repoRoot "data\chats"
if (-not (Test-Path $chatsDir)) { New-Item -ItemType Directory -Path $chatsDir -Force | Out-Null }

if ($SourceDir -and (Test-Path $SourceDir)) {
  Get-ChildItem -Path $SourceDir -Filter "*.md" -File | ForEach-Object {
    $dest = Join-Path $chatsDir $_.Name
    if (-not (Test-Path $dest)) {
      $raw = Get-Content -Raw $_.FullName
      if ($raw -notmatch '^---\r?\n') {
        $dateStr = $_.LastWriteTime.ToString("yyyy-MM-dd")
        $title = [System.IO.Path]::GetFileNameWithoutExtension($_.Name) -replace '[-_]+', ' '
        $id = "chat_" + ($dateStr -replace '-', '') + "_" + ([guid]::NewGuid().ToString("N").Substring(0, 5))
        $fm = @"
---
id: "$id"
type: "ai_chat"
title: "$title"
project: "$DefaultProject"
status: "active"
tags: ["imported"]
updated: "$dateStr"
summary: "Imported Markdown conversation"
---

"@
        Set-Content -Path $dest -Value ($fm + $raw) -Encoding UTF8
      } else {
        Copy-Item -Path $_.FullName -Destination $dest
      }
      Write-Host "Imported chat: $($_.Name)" -ForegroundColor Green
    }
  }
}

$rebuildScript = Join-Path $PSScriptRoot "rebuild-chat-index.mjs"
& node $rebuildScript $chatsDir
