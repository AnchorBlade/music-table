@echo off
setlocal
cd /d "%~dp0"
title Music Table

if not defined MUSIC_TABLE_API_PORT set "MUSIC_TABLE_API_PORT=5192"
set "PORT=%MUSIC_TABLE_API_PORT%"

where node >nul 2>nul
if errorlevel 1 (
  echo [music-table] Node.js not found. Install Node.js 18+ first.
  pause
  exit /b 1
)

if not exist "node_modules" (
  echo [music-table] Installing dependencies...
  call npm install --no-audit --no-fund --ignore-scripts
  if errorlevel 1 (
    echo [music-table] Dependency install failed. Check network and retry.
    pause
    exit /b 1
  )
)

if not exist "dist\index.html" (
  echo [music-table] Building frontend...
  call npm run build >nul 2>nul
  if not exist "dist\index.html" (
    if exist "node_modules\@esbuild\win32-x64\esbuild.exe" (
      echo [music-table] Building with esbuild...
      "node_modules\@esbuild\win32-x64\esbuild.exe" src\main.tsx --bundle --format=esm --jsx=automatic --target=es2020 --outdir=dist --minify --loader:.css=css
    )
  )
  if not exist "dist\index.html" (
    echo [music-table] Frontend build failed.
    pause
    exit /b 1
  )
)

echo [music-table] Starting: http://127.0.0.1:%PORT%/
echo [music-table] Press Ctrl+C to stop.
start "" powershell -NoProfile -WindowStyle Hidden -Command "Start-Sleep -Seconds 2; Start-Process 'http://127.0.0.1:%PORT%/'"

node server\index.mjs
set "EXITCODE=%ERRORLEVEL%"
if not "%EXITCODE%"=="0" (
  echo [music-table] Server exited with code %EXITCODE%. Port %PORT% may be in use.
  pause
)
endlocal & exit /b %EXITCODE%
