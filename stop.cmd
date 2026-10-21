@echo off
setlocal
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0stop.ps1"
if errorlevel 1 (
  echo.
  echo Product Bridge was not stopped. Read the message above.
  pause
  exit /b 1
)
exit /b 0
