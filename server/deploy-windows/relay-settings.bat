@echo off
rem Settings shared by SETUP.bat, run-relay.bat, start-relay.bat and stop-relay.bat.
rem Change them here (or in relay-settings.local.bat, which is read after this file and
rem overrides it), then run SETUP.bat again.

rem Cloudflare Tunnel name and the public host name pointed at it
set "TUNNEL=aosrelay"
set "HOSTNAME=aosrelay.example.org"
rem pm2 process names
set "PM2_RELAY=aosrelay"
set "PM2_TUNNEL=aostunnel"
rem Local port for the relay
set "PORT=8792"
rem The piqueserver on this machine: listed first and joinable through loopback
set "GAME=127.0.0.1:32887"
rem Other addresses of that server (its public name or IP, comma-separated): players who type
rem one are sent to it through loopback. Its entry on the master list is matched by NAME.
set "ALIASES="
rem The server's name (or part of it) on the master list; also the page's button with ACCESS=only
set "NAME="
rem Which servers players can join through the relay:
rem   open  any public server, and the master list is shown (the default)
rem   list  only the servers on the master list, and the one above
rem   only  only the server above: the page shows one "Connect to NAME" button in place of the
rem         server list and join by address, and the relay address is not a setting.
rem Every relay player reaches a server from this machine's one IP address. A server that bans
rem that address shuts out every relay player at once, and a player who misbehaves elsewhere
rem gets this machine banned there, so "only" is the safe choice for a relay run for one server.
set "ACCESS=open"
rem More page origins allowed to use the relay (comma-separated), for a copy of the
rem site hosted somewhere else. The relay always accepts its own host.
set "EXTRA_ORIGINS="
rem Online lobbies and high scores: empty = kept by this relay; a URL = that lobby server
rem (e.g. a Cloudflare Worker from server/worker); "off" = none
set "LOBBY="
rem Anything else to pass to relay.mjs (node relay.mjs --help lists the options)
set "EXTRA_ARGS="

if exist "%~dp0relay-settings.local.bat" call "%~dp0relay-settings.local.bat"

set "RELAYDIR=%~dp0"
if "%RELAYDIR:~-1%"=="\" set "RELAYDIR=%RELAYDIR:~0,-1%"
rem relay.mjs and lobby-*.mjs live in app\ (a virus scanner once locked the name relay.mjs here)
set "APPDIR=%RELAYDIR%\app"
set "RELAY_ARGS=--host 127.0.0.1 --port %PORT% --trust-proxy --static "%RELAYDIR%\dist" --allow %GAME% --pin %GAME% --game-config "%RELAYDIR%\..\config.toml" --add-origin https://%HOSTNAME%"
if defined ALIASES set "RELAY_ARGS=%RELAY_ARGS% --alias %ALIASES%"
if defined NAME set "RELAY_ARGS=%RELAY_ARGS% --pin-name "%NAME%" --label "%NAME%""
if /i "%ACCESS%"=="only" set "RELAY_ARGS=%RELAY_ARGS% --only-pins"
if /i "%ACCESS%"=="list" set "RELAY_ARGS=%RELAY_ARGS% --list"
if /i "%ACCESS%"=="open" set "RELAY_ARGS=%RELAY_ARGS% --open"
if /i "%LOBBY%"=="off" (set "RELAY_ARGS=%RELAY_ARGS% --no-lobby") else if defined LOBBY set "RELAY_ARGS=%RELAY_ARGS% --lobby-url %LOBBY%"
if defined EXTRA_ORIGINS set "RELAY_ARGS=%RELAY_ARGS% --add-origin %EXTRA_ORIGINS%"
if defined EXTRA_ARGS set "RELAY_ARGS=%RELAY_ARGS% %EXTRA_ARGS%"
exit /b 0
