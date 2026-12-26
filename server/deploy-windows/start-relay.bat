@echo off
rem Starts the relay and its tunnel under pm2 again (after stop-relay.bat, for
rem example). SETUP.bat's Startup-folder entry does the same after a reboot.
rem If pm2 has nothing saved for them yet, it runs SETUP.bat instead.
setlocal
pushd "%~dp0"
call "%~dp0relay-settings.bat"
set "PATH=%ProgramFiles%\nodejs;%APPDATA%\npm;%PATH%"
set "PM2=%APPDATA%\npm\pm2.cmd"
if not exist "%PM2%" set "PM2=pm2"
call "%PM2%" describe %PM2_RELAY% >nul 2>&1
if errorlevel 1 call "%PM2%" resurrect
call "%PM2%" describe %PM2_RELAY% >nul 2>&1
if errorlevel 1 (
  popd
  call "%~dp0SETUP.bat"
  exit /b
)
call "%PM2%" start %PM2_RELAY%
call "%PM2%" start %PM2_TUNNEL%
call "%PM2%" ls
popd
pause
