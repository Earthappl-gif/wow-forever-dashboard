@echo off
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0guild-invites.ps1" -Remove
pause
