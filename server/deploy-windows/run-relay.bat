@echo off
rem Runs the relay in this window (to watch its log, or to test without pm2).
rem The pm2 copy uses the same port: run stop-relay.bat first. The tunnel
rem (pm2 process aostunnel) reaches this one too while it is running.
rem Ctrl+C stops it; start-relay.bat brings the pm2 copy back.
setlocal
pushd "%~dp0"
call "%~dp0relay-settings.bat"
set "NODE="
for /f "delims=" %%i in ('where node 2^>nul') do if not defined NODE set "NODE=%%i"
if not defined NODE if exist "%ProgramFiles%\nodejs\node.exe" set "NODE=%ProgramFiles%\nodejs\node.exe"
if not defined NODE (echo Node.js 18+ not found: run SETUP.bat. & pause & exit /b 1)
echo http://127.0.0.1:%PORT%/ on this machine, https://%HOSTNAME%/ through the tunnel
"%NODE%" "%APPDIR%\relay.mjs" %RELAY_ARGS% --verbose
set "result=%ERRORLEVEL%"
popd
pause
exit /b %result%
