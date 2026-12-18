# Music Table launcher (Windows PowerShell 5.1 / PowerShell 7 compatible)
# Usage:
#   .\start.ps1                 Start on port 5192 and open the browser
#   .\start.ps1 -NoBrowser      Start the server only
#   .\start.ps1 -Port 5200      Use another port
#   .\start.ps1 -Rebuild        Force a frontend rebuild before starting
param(
  [int]$Port = 0,
  [switch]$NoBrowser,
  [switch]$Rebuild
)

$ErrorActionPreference = "Stop"

Set-Location -LiteralPath $PSScriptRoot

if ($Port -le 0) {
  $Port = if ($env:MUSIC_TABLE_API_PORT) { [int]$env:MUSIC_TABLE_API_PORT } else { 5192 }
}
$env:MUSIC_TABLE_API_PORT = "$Port"

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Host "[music-table] Node.js not found. Install Node.js 18+ first." -ForegroundColor Red
  exit 1
}

if (-not (Test-Path -LiteralPath "node_modules")) {
  Write-Host "[music-table] Installing dependencies..." -ForegroundColor Yellow
  & npm install --no-audit --no-fund --ignore-scripts
  if ($LASTEXITCODE -ne 0) {
    Write-Host "[music-table] Dependency install failed. Check network and retry." -ForegroundColor Red
    exit 1
  }
}

function Build-Frontend {
  Write-Host "[music-table] Building frontend..." -ForegroundColor Yellow
  & npm run build 2>$null
  if (-not (Test-Path -LiteralPath "dist\index.html")) {
    $esbuild = "node_modules\@esbuild\win32-x64\esbuild.exe"
    if (Test-Path -LiteralPath $esbuild) {
      Write-Host "[music-table] Building with esbuild..." -ForegroundColor Yellow
      & $esbuild src\main.tsx --bundle --format=esm --jsx=automatic --target=es2020 --outdir=dist --minify --loader:.css=css
    }
  }
}

if ($Rebuild -or -not (Test-Path -LiteralPath "dist\index.html")) {
  Build-Frontend
}

if (-not (Test-Path -LiteralPath "dist\index.html")) {
  Write-Host "[music-table] Frontend build failed." -ForegroundColor Red
  exit 1
}

$url = "http://127.0.0.1:$Port/"
Write-Host "[music-table] Starting: $url" -ForegroundColor Green
Write-Host "[music-table] Press Ctrl+C to stop."

if (-not $NoBrowser) {
  Start-Process "powershell" -WindowStyle Hidden -ArgumentList @(
    "-NoProfile", "-Command",
    "Start-Sleep -Seconds 2; Start-Process '$url'"
  )
}

& node server\index.mjs
