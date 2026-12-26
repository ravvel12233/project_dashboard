<#
.SYNOPSIS
  Mints a 1-hour server-side auto-expiring GitHub App installation token scoped ONLY to project_dashboard.
  Run this script YOURSELF in your own terminal before an active AI coding session.
  Keep your .pem private key in a folder blocked by Antigravity's Deny list (e.g. ~/.secrets/gh-hub-app).
#>
[CmdletBinding()]
param(
  [string]$ConfigPath = (Join-Path $env:USERPROFILE ".secrets\gh-hub-app\config.json")
)

$ErrorActionPreference = "Stop"

if (-not (Test-Path $ConfigPath)) {
  Write-Error @"
Config not found at: $ConfigPath
Create it OUTSIDE this workspace with:
{
  "appId": "123456",
  "installationId": "98765432",
  "privateKeyPath": "$($env:USERPROFILE.Replace('\','\\'))\\.secrets\\gh-hub-app\\private-key.pem",
  "repoOwner": "ravvel12233",
  "repoName": "project_dashboard"
}
See docs/GITHUB_SESSION_AUTOMATION.md for full setup.
"@
  exit 1
}

$cfg = Get-Content -Raw $ConfigPath | ConvertFrom-Json
if (-not (Test-Path $cfg.privateKeyPath)) {
  Write-Error "Private key not found at: $($cfg.privateKeyPath)"
  exit 1
}

# Sign 9-minute RS256 JWT using Node's built-in crypto (zero npm packages)
$jwtScript = @"
const fs = require('fs');
const crypto = require('crypto');
const appId = process.argv[1];
const keyPath = process.argv[2];
const now = Math.floor(Date.now() / 1000);
const b64u = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
const header = b64u({ alg: 'RS256', typ: 'JWT' });
const payload = b64u({ iat: now - 60, exp: now + 540, iss: String(appId) });
const unsigned = header + '.' + payload;
const key = fs.readFileSync(keyPath, 'utf8');
const sig = crypto.createSign('RSA-SHA256').update(unsigned).sign(key, 'base64url');
process.stdout.write(unsigned + '.' + sig);
"@

$jwt = & node -e $jwtScript $cfg.appId $cfg.privateKeyPath
if ($LASTEXITCODE -ne 0 -or -not $jwt) {
  Write-Error "Failed to sign GitHub App JWT with Node."
  exit 1
}

$uri = "https://api.github.com/app/installations/$($cfg.installationId)/access_tokens"
$body = @{
  repositories = @($cfg.repoName)
  permissions  = @{
    contents = "write"
    metadata = "read"
  }
} | ConvertTo-Json -Depth 4

$headers = @{
  Authorization          = "Bearer $jwt"
  Accept                 = "application/vnd.github+json"
  "X-GitHub-Api-Version" = "2022-11-28"
  "User-Agent"           = "project-dashboard-session"
}

$resp = Invoke-RestMethod -Method Post -Uri $uri -Headers $headers -Body $body -ContentType "application/json"
if (-not $resp.token) {
  Write-Error "GitHub did not return an installation access token."
  exit 1
}

$sessionFile = Join-Path $env:TEMP "pd-gh-session-token.json"
$sessionObj = @{
  token      = $resp.token
  expiresAt  = $resp.expires_at
  repoOwner  = $cfg.repoOwner
  repoName   = $cfg.repoName
  createdAt  = (Get-Date).ToUniversalTime().ToString("o")
}
$sessionObj | ConvertTo-Json | Set-Content -Path $sessionFile -Encoding UTF8

# Configure repo-local ephemeral credential helper ONLY if .git exists
$repoRoot = Split-Path -Parent $PSScriptRoot
if (Test-Path (Join-Path $repoRoot ".git")) {
  $helperCmd = "!node -e `"const fs=require('fs');const f=process.env.TEMP+'\\\\pd-gh-session-token.json';if(!fs.existsSync(f))process.exit(0);const d=JSON.parse(fs.readFileSync(f,'utf8'));if(Date.now()>Date.parse(d.expiresAt))process.exit(0);process.stdout.write('username=x-access-token\\npassword='+d.token+'\\n');`""
  git -C $repoRoot config --local credential.helper ""
  git -C $repoRoot config --local --add credential.helper $helperCmd
}

Write-Host "GitHub App session started (scoped strictly to $($cfg.repoOwner)/$($cfg.repoName))." -ForegroundColor Green
Write-Host "Auto-expires on GitHub servers at: $($resp.expires_at)" -ForegroundColor Cyan
Write-Host "Run .\scripts\end-gh-session.ps1 when finished to revoke immediately." -ForegroundColor Yellow
