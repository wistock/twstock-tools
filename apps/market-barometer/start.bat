@echo off
rem Windows launcher. Keep this file ASCII-only: cmd.exe misreads UTF-8 text in .bat files.
rem The real steps (install Node.js if missing, npm ci --omit=dev from package-lock.json, setup, start) are in scripts\start-windows.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\start-windows.ps1" %*
if errorlevel 2 pause
