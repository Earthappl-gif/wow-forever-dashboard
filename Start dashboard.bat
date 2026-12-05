@echo off
if not exist "%~dp0start-dashboard.ps1" (
  echo.
  echo The zip is not extracted yet.
  echo Close this window, right-click the zip file, choose Extract All,
  echo then double-click Start dashboard inside the new folder.
  echo.
  pause
  exit /b 1
)
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0start-dashboard.ps1"
