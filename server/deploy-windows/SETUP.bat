@echo off
rem ===========================================================================
rem  Ace of Spades HTML5 relay: one-click setup (Cloudflare Tunnel + pm2).
rem
rem  Run this on the game server machine, from the webrelay folder. It:
rem    1. finds Node.js 18+ (installs the LTS with winget if missing)
rem    2. finds pm2 (installs it with npm if missing)
rem    3. finds cloudflared by full path (PATH, Program Files, WinGet links,
rem       this folder); installs it with winget, or downloads it here
rem    4. signs in to Cloudflare once (a browser opens: pick viosarcade.xyz),
rem       creates the tunnel and points the host name at it
rem    5. starts the relay (which also serves the game pages) and the tunnel
rem       under pm2 and saves them
rem    6. adds a Startup-folder entry so both come back after a reboot
rem  Safe to run again: finished steps are skipped, the pm2 processes restart.
rem  Settings: relay-settings.bat.
rem ===========================================================================
setlocal EnableExtensions
pushd "%~dp0"
call "%~dp0relay-settings.bat"

if not exist "app\relay.mjs" goto :nofiles
if not exist "dist\index.html" goto :nofiles

echo.
echo === 1/6 Node.js
call :findnode
if not defined NODE (
  echo Node.js 18+ not found: installing the LTS with winget...
  winget install --id OpenJS.NodeJS.LTS -e --accept-source-agreements --accept-package-agreements
  call :findnode
)
if not defined NODE goto :nonode
echo Using "%NODE%"
for %%i in ("%NODE%") do set "NODEDIR=%%~dpi"
set "PATH=%NODEDIR%;%APPDATA%\npm;%PATH%"

echo.
echo === 2/6 pm2
call :findpm2
if not defined PM2 (
  echo pm2 not found: installing it with npm...
  call "%NODEDIR%npm.cmd" install -g pm2 --no-audit --no-fund
  call :findpm2
)
if not defined PM2 goto :nopm2
echo Using "%PM2%"

echo.
echo === 3/6 cloudflared
call :findcf
if not defined CF (
  echo cloudflared not found: trying winget...
  winget install --id Cloudflare.cloudflared -e --accept-source-agreements --accept-package-agreements
  call :findcf
)
if not defined CF (
  echo Downloading cloudflared into this folder...
  if not exist "bin" mkdir "bin"
  curl.exe -fL -o "bin\cloudflared.exe" "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe"
  call :findcf
)
if not defined CF goto :nocf
echo Using "%CF%"

echo.
echo === 4/6 Cloudflare tunnel %TUNNEL% for %HOSTNAME%
if exist "%USERPROFILE%\.cloudflared\cert.pem" goto :signedin
echo Signing in to Cloudflare: a browser window opens, choose viosarcade.xyz.
"%CF%" tunnel login
if errorlevel 1 goto :loginfail
:signedin
"%CF%" tunnel list | findstr /c:" %TUNNEL% " >nul
if not errorlevel 1 goto :havetunnel
"%CF%" tunnel create %TUNNEL%
if errorlevel 1 goto :tunnelfail
:havetunnel
rem (fails harmlessly if the DNS record already exists)
"%CF%" tunnel route dns %TUNNEL% %HOSTNAME%

echo.
echo === 5/6 starting the relay and the tunnel under pm2
call "%PM2%" delete %PM2_RELAY% >nul 2>&1
call "%PM2%" start "%NODE%" --name %PM2_RELAY% --interpreter none --cwd "%RELAYDIR%" -- "%APPDIR%\relay.mjs" %RELAY_ARGS%
if errorlevel 1 goto :startfail
call "%PM2%" delete %PM2_TUNNEL% >nul 2>&1
call "%PM2%" start "%CF%" --name %PM2_TUNNEL% --interpreter none -- tunnel run --url http://127.0.0.1:%PORT% %TUNNEL%
if errorlevel 1 goto :startfail
call "%PM2%" save

echo.
echo === 6/6 start after a reboot
set "STARTUP=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\aos-html5-relay.bat"
> "%STARTUP%" echo @echo off
>> "%STARTUP%" echo rem Ace of Spades HTML5 relay and tunnel (written by SETUP.bat in %RELAYDIR%)
>> "%STARTUP%" echo set "PATH=%NODEDIR%;%APPDATA%\npm;%%PATH%%"
>> "%STARTUP%" echo call "%PM2%" describe %PM2_RELAY% ^>nul 2^>^&1
>> "%STARTUP%" echo if errorlevel 1 call "%PM2%" resurrect
echo Wrote "%STARTUP%"

call "%PM2%" ls
echo.
echo Done. Players open https://%HOSTNAME%/
echo   or join straight away: https://%HOSTNAME%/?ip=%GAME%
echo Check: https://%HOSTNAME%/servers lists the servers.
echo Logs: pm2 logs %PM2_RELAY%  /  pm2 logs %PM2_TUNNEL%
popd
if /i not "%~1"=="nopause" pause
exit /b 0

rem ---- helpers ------------------------------------------------------------------
:findnode
set "NODE="
for /f "delims=" %%i in ('where node 2^>nul') do if not defined NODE set "NODE=%%i"
if not defined NODE if exist "%ProgramFiles%\nodejs\node.exe" set "NODE=%ProgramFiles%\nodejs\node.exe"
if not defined NODE exit /b 0
"%NODE%" -e "process.exit(+process.versions.node.split('.')[0] >= 18 ? 0 : 1)"
if errorlevel 1 (
  echo "%NODE%" is older than Node 18.
  set "NODE="
)
exit /b 0

:findpm2
set "PM2="
if exist "%APPDATA%\npm\pm2.cmd" set "PM2=%APPDATA%\npm\pm2.cmd"
if not defined PM2 for /f "delims=" %%i in ('where pm2.cmd 2^>nul') do if not defined PM2 set "PM2=%%i"
exit /b 0

:findcf
set "CF="
for /f "delims=" %%i in ('where cloudflared 2^>nul') do if not defined CF set "CF=%%i"
if not defined CF if exist "%ProgramFiles%\cloudflared\cloudflared.exe" set "CF=%ProgramFiles%\cloudflared\cloudflared.exe"
if not defined CF if exist "%ProgramFiles(x86)%\cloudflared\cloudflared.exe" set "CF=%ProgramFiles(x86)%\cloudflared\cloudflared.exe"
if not defined CF if exist "%LOCALAPPDATA%\Microsoft\WinGet\Links\cloudflared.exe" set "CF=%LOCALAPPDATA%\Microsoft\WinGet\Links\cloudflared.exe"
if not defined CF if exist "%USERPROFILE%\cloudflared.exe" set "CF=%USERPROFILE%\cloudflared.exe"
if not defined CF if exist "%~dp0bin\cloudflared.exe" set "CF=%~dp0bin\cloudflared.exe"
exit /b 0

:nofiles
echo app\relay.mjs or dist\index.html is missing from this folder. Copy the relay here first
echo (node server/deploy-windows/package.mjs ^<this folder^> in the project).
goto :failed
:nonode
echo Could not find or install Node.js 18+. Install the LTS from https://nodejs.org and run this again.
goto :failed
:nopm2
echo Could not find or install pm2.
goto :failed
:nocf
echo Could not find, install or download cloudflared.
goto :failed
:loginfail
echo Cloudflare sign-in failed.
goto :failed
:tunnelfail
echo Could not create the tunnel %TUNNEL%.
goto :failed
:startfail
echo pm2 could not start a process. See: pm2 logs
goto :failed
:failed
popd
if /i not "%~1"=="nopause" pause
exit /b 1
