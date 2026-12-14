@echo off
chcp 65001 >nul
setlocal
pushd "%~dp0"
echo.
echo   === Cancri (Ï¬n— {•x} ===
echo.
echo   1. êx}ŸýÝY(Ï†ò data\
echo   2. hè d+ data\Mn/¨h	
echo   0. Öˆ
echo.
set /p CH=  ÷	é [0/1/2]: 
if "%CH%"=="0" goto end
set "NODE_EXE="
for /f "delims=" %%i in ('where node 2^>nul') do if not defined NODE_EXE set "NODE_EXE=%%i"
if not defined NODE_EXE if exist "%ProgramFiles%\nodejs\node.exe" set "NODE_EXE=%ProgramFiles%\nodejs\node.exe"
if not defined NODE_EXE (
  echo   [!] ¡~0 Node.jsàÕx}
  pause & goto end
)
if "%CH%"=="2" (
  "%NODE_EXE%" "x}hè.mjs" --purge
) else (
  "%NODE_EXE%" "x}hè.mjs"
)
echo.
pause
end:
popd
endlocal
