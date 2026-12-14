setlocal
pushd "%~dp0"
set "NODE_EXE="
for /f "delims=" %%i in ('where node 2^>nul') do if not defined NODE_EXE set "NODE_EXE=%%i"
if not defined NODE_EXE if exist "%ProgramFiles%\nodejs\node.exe" set "NODE_EXE=%ProgramFiles%\nodejs\node.exe"
if not defined NODE_EXE if exist "%ProgramFiles(x86)%\nodejs\node.exe" set "NODE_EXE=%ProgramFiles(x86)%\nodejs\node.exe"
if not defined NODE_EXE if exist "%LOCALAPPDATA%\Programs\nodejs\node.exe" set "NODE_EXE=%LOCALAPPDATA%\Programs\nodejs\node.exe"
if not defined NODE_EXE goto NONODE
echo.
echo   This will GRACEFULLY CLOSE Cancri Code once, then reopen it with the
echo   debug port so the usage overlay can attach. No /F kill is used.
echo.
pause
"%NODE_EXE%" "%~dp0boot.mjs" --takeover
goto END
:NONODE
echo   [x] Node.js not found.
pause
:END
popd
endlocal
