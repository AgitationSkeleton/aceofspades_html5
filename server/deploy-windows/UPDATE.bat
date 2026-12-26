@echo off
rem ===========================================================================
rem  Ace of Spades HTML5 relay: restart on new files, with a health check and
rem  roll-back.
rem
rem  Run it on the game server after a new package has been copied into this
rem  folder (node server/deploy-windows/package.mjs <this folder>), or after
rem  editing app\relay.mjs here. It:
rem    1. checks relay.mjs for syntax errors (no restart if it has any)
rem    2. restarts the pm2 relay process (name from relay-settings.bat)
rem    3. checks that http://127.0.0.1:PORT/health answers "ok" within 15 s
rem    4. good: keeps a copy of relay.mjs and dist\ in backup\last-good (the one
rem       before it moves to backup\older)
rem       bad: puts backup\last-good back, restarts again and checks again; the
rem       failed relay.mjs is kept as backup\failed-relay.mjs
rem  The first run has nothing to roll back to; every later one does.
rem  It also picks up changed relay-settings*.bat (the process starts afresh).
rem ===========================================================================
setlocal EnableExtensions
pushd "%~dp0"
call "%~dp0relay-settings.bat"
set "BACKUP=%RELAYDIR%\backup"

if not exist "app\relay.mjs" goto :nofiles
if not exist "dist\index.html" goto :nofiles

call :findnode
if not defined NODE goto :nonode
for %%i in ("%NODE%") do set "NODEDIR=%%~dpi"
set "PATH=%NODEDIR%;%APPDATA%\npm;%PATH%"
call :findpm2
if not defined PM2 goto :nopm2
call "%PM2%" describe %PM2_RELAY% >nul 2>&1
if errorlevel 1 goto :noprocess

echo.
echo === 1/4 checking relay.mjs
"%NODE%" --check "%APPDIR%\relay.mjs"
if errorlevel 1 (
  echo relay.mjs has a syntax error.
  goto :rollback
)
echo OK

echo.
echo === 2/4 restarting pm2 process %PM2_RELAY%
call :startrelay
if errorlevel 1 goto :rollback

echo.
echo === 3/4 waiting for http://127.0.0.1:%PORT%/health
call :health
if errorlevel 1 goto :rollback
echo The relay answers "ok".

echo.
echo === 4/4 keeping these files as the last good version
if exist "%BACKUP%\older" rmdir /s /q "%BACKUP%\older"
if exist "%BACKUP%\last-good" move "%BACKUP%\last-good" "%BACKUP%\older" >nul
call :snapshot "%BACKUP%\last-good"
if errorlevel 1 (
  echo Could not write "%BACKUP%\last-good". The update itself is running fine.
  goto :done
)
echo Saved to "%BACKUP%\last-good"
echo.
echo UPDATE OK: the new relay is running.
goto :done

:rollback
echo.
echo *** The new version did not come up. ***
if not exist "%BACKUP%\last-good\relay.mjs" (
  echo There is no backup to roll back to (the first run of UPDATE.bat makes one^).
  echo See: pm2 logs %PM2_RELAY%
  goto :failed
)
echo Rolling back to "%BACKUP%\last-good"...
copy /y "%APPDIR%\relay.mjs" "%BACKUP%\failed-relay.mjs" >nul
copy /y "%BACKUP%\last-good\relay.mjs" "%APPDIR%\relay.mjs" >nul
for %%f in (lobby-core.mjs lobby-node.mjs maprepo.mjs) do if exist "%BACKUP%\last-good\%%f" copy /y "%BACKUP%\last-good\%%f" "%APPDIR%\%%f" >nul
robocopy "%BACKUP%\last-good\dist" "%RELAYDIR%\dist" /MIR /NFL /NDL /NJH /NJS /NP >nul
if errorlevel 8 echo Copying dist\ back failed.
call :startrelay
call :health
if errorlevel 1 (
  echo ROLLBACK FAILED: the old version does not answer either. See: pm2 logs %PM2_RELAY%
  goto :failed
)
echo ROLLED BACK: the previous version is running again. The failed relay.mjs is
echo "%BACKUP%\failed-relay.mjs"; see pm2 logs %PM2_RELAY% for why it failed.
goto :failed

:done
popd
if /i not "%~1"=="nopause" pause
exit /b 0

:failed
popd
if /i not "%~1"=="nopause" pause
exit /b 1

rem ---- helpers ------------------------------------------------------------------
rem :health  exit code 0 if /health answers "ok" within 15 seconds
:health
"%NODE%" -e "const end=Date.now()+15000;(async()=>{await new Promise(r=>setTimeout(r,1500));while(Date.now()<end){try{const r=await fetch('http://127.0.0.1:%PORT%/health',{signal:AbortSignal.timeout(2000)});if((await r.text()).trim()==='ok')process.exit(0)}catch(e){}await new Promise(r=>setTimeout(r,1000))}process.exit(1)})()"
if errorlevel 1 (
  echo No "ok" from http://127.0.0.1:%PORT%/health within 15 seconds.
  exit /b 1
)
exit /b 0

rem :startrelay  starts the pm2 process afresh from app\relay.mjs with today's
rem settings (a plain pm2 restart would keep the script path it was started with)
:startrelay
call "%PM2%" delete %PM2_RELAY% >nul 2>&1
call "%PM2%" start "%NODE%" --name %PM2_RELAY% --interpreter none --cwd "%RELAYDIR%" -- "%APPDIR%\relay.mjs" %RELAY_ARGS%
if errorlevel 1 exit /b 1
call "%PM2%" save >nul
exit /b 0

rem :snapshot DIR  copies relay.mjs, lobby-node.mjs, lobby-core.mjs, maprepo.mjs and dist\ into DIR
:snapshot
mkdir "%~1" 2>nul
copy /y "%APPDIR%\relay.mjs" "%~1\relay.mjs" >nul || exit /b 1
for %%f in (lobby-core.mjs lobby-node.mjs maprepo.mjs) do if exist "%APPDIR%\%%f" copy /y "%APPDIR%\%%f" "%~1\%%f" >nul
robocopy "%RELAYDIR%\dist" "%~1\dist" /MIR /NFL /NDL /NJH /NJS /NP >nul
if errorlevel 8 exit /b 1
exit /b 0

rem (the same Node.js and pm2 lookup as SETUP.bat)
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

:nofiles
echo app\relay.mjs or dist\index.html is missing from this folder. Copy the relay here first
echo (node server/deploy-windows/package.mjs ^<this folder^> in the project).
goto :failed
:nonode
echo Node.js 18+ not found: run SETUP.bat.
goto :failed
:nopm2
echo pm2 not found: run SETUP.bat.
goto :failed
:noprocess
echo pm2 has no process %PM2_RELAY%: run SETUP.bat first.
goto :failed
