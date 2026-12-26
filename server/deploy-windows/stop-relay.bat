@echo off
rem Stops the relay and its tunnel (pm2 keeps them listed; start-relay.bat
rem starts them again). The game server itself is not touched.
setlocal
call "%~dp0relay-settings.bat"
set "PATH=%ProgramFiles%\nodejs;%APPDATA%\npm;%PATH%"
set "PM2=%APPDATA%\npm\pm2.cmd"
if not exist "%PM2%" set "PM2=pm2"
call "%PM2%" stop %PM2_RELAY%
call "%PM2%" stop %PM2_TUNNEL%
call "%PM2%" ls
pause
