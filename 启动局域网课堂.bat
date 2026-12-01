@echo off
chcp 936 >nul
setlocal enabledelayedexpansion

rem === Node.js location detection ===
if exist "%~dp0node\node.exe" (
  set "NODE_EXE=%~dp0node\node.exe"
  goto start
)
if exist "%~dp0node-win-x64\node.exe" (
  set "NODE_EXE=%~dp0node-win-x64\node.exe"
  goto start
)
where node >nul 2>nul
if !errorlevel! neq 0 (
  echo.
  echo ============================================
  echo   [Error] Node.js not found / not in PATH
  echo ============================================
  echo.
  echo   Option 1: Install Node.js
  echo              https://nodejs.org/zh-cn/download
  echo              (install the "LTS" version, check "Add to PATH")
  echo.
  echo   Option 2: Portable Node.js (no install needed)
  echo              1. Download: https://nodejs.org/dist/latest-v22.x.x/node-v22.x.x-win-x64.zip
  echo              2. Extract the "node" folder next to this .bat file
  echo              3. Re-run this .bat
  echo.
  echo ============================================
  echo.
  pause
  exit /b 1
)
set "NODE_EXE=node"

:start

echo.
echo ============================================
echo   xiaoshu classroom server starting ...
echo ============================================
echo.
start "xiaoshu-server" !NODE_EXE! "%~dp0xiaoshu-server.js"
timeout /t 2 /nobreak >nul
echo.
echo   [Teacher]   http://localhost:8080/teacher.html
echo   [Students]  See URL at top of the dashboard
echo   [Stop]      Close this window or press Ctrl+C
echo.
echo ============================================
echo.
start "" http://localhost:8080/teacher.html
pause >nul
