@echo off
setlocal
where node.exe >nul 2>&1
if errorlevel 1 (
  echo FrameLab Setup requires Node.js 22 or newer with npm. Install Node.js, then open this file again.
  pause
  exit /b 1
)
node.exe "%~dp0framelab-setup.mjs"
if errorlevel 1 (
  pause
  exit /b 1
)
