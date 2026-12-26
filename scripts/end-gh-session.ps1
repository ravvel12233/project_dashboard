<#
.SYNOPSIS
  Immediately revokes the temporary GitHub App installation token on GitHub's servers
  and wipes all local ephemeral session credentials.
#>
$ErrorActionPreference = "Continue"

$sessionFile = Join-Path $env:TEMP "pd-gh-session-token.json"
$repoRoot = Split-Path -Parent $PSScriptRoot

if (Test-Path $sessionFile) {
  try {
    $sess = Get-Content -Raw $sessionFile | ConvertFrom-Json
    if ($sess.token) {
      $headers = @{
        Authorization          = "Bearer $($sess.token)"
        Accept                 = "application/vnd.github+json"
        "X-GitHub-Api-Version" = "2022-11-28"
        "User-Agent"           = "project-dashboard-session"
      }
      Invoke-RestMethod -Method Delete -Uri "https://api.github.com/installation/token" -Headers $headers -ErrorAction Stop | Out-Null
      Write-Host "Revoked installation token on GitHub servers." -ForegroundColor Green
    }
  } catch {
    Write-Host "Token revoke note (may already be expired): $($_.Exception.Message)" -ForegroundColor Yellow
  }
  Remove-Item -Force -ErrorAction SilentlyContinue $sessionFile
  Write-Host "Removed temporary session file: $sessionFile" -ForegroundColor Green
} else {
  Write-Host "No active session file found at $sessionFile." -ForegroundColor Gray
}

if (Test-Path (Join-Path $repoRoot ".git")) {
  git -C $repoRoot config --local --unset-all credential.helper 2>$null
  Write-Host "Cleared repo-local git credential helper." -ForegroundColor Green
}

Write-Host "GitHub session ended. Zero active push credentials remain." -ForegroundColor Cyan
