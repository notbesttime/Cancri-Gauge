@echo off
chcp 65001 >nul
setlocal
pushd "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0ØŸëw¹.ps1"
echo.
pause
popd
endlocal
