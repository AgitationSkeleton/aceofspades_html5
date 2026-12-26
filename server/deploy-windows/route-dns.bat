@echo off
rem Points more web addresses at this relay's Cloudflare tunnel (one DNS record each), so the site
rem answers on them too. The relay itself needs no change: it serves whatever address reaches it.
rem   route-dns.bat                 the addresses in EXTRA_HOSTNAMES (relay-settings.local.bat)
rem   route-dns.bat aos.example.org one address
rem cloudflared is found by its full path (it is usually not on PATH), as SETUP.bat does.
setlocal EnableExtensions
pushd "%~dp0"
call "%~dp0relay-settings.bat"
set "NAMES=%*"
if not defined NAMES set "NAMES=%EXTRA_HOSTNAMES%"
if not defined NAMES (
  echo No address given. Usage: route-dns.bat aos.example.org
  echo ^(or set EXTRA_HOSTNAMES in relay-settings.local.bat^)
  goto :failed
)
call :findcf
if not defined CF (
  echo cloudflared.exe not found: run SETUP.bat first.
  goto :failed
)
echo Using "%CF%", tunnel %TUNNEL%
set "BAD="
for %%h in (%NAMES%) do (
  echo.
  echo === %%h
  "%CF%" tunnel route dns %TUNNEL% %%h
  if errorlevel 1 (
    echo That did not work. If a DNS record for %%h already exists, delete it in the
    echo Cloudflare dashboard ^(DNS^) and run this again.
    set "BAD=1"
  ) else (
    echo %%h now leads to this relay. Try: https://%%h/health
  )
)
popd
if /i not "%~1"=="nopause" pause
if defined BAD exit /b 1
exit /b 0

:failed
popd
pause
exit /b 1

rem (the same lookup as SETUP.bat)
:findcf
set "CF="
for /f "delims=" %%i in ('where cloudflared 2^>nul') do if not defined CF set "CF=%%i"
if not defined CF if exist "%ProgramFiles%\cloudflared\cloudflared.exe" set "CF=%ProgramFiles%\cloudflared\cloudflared.exe"
if not defined CF if exist "%ProgramFiles(x86)%\cloudflared\cloudflared.exe" set "CF=%ProgramFiles(x86)%\cloudflared\cloudflared.exe"
if not defined CF if exist "%LOCALAPPDATA%\Microsoft\WinGet\Links\cloudflared.exe" set "CF=%LOCALAPPDATA%\Microsoft\WinGet\Links\cloudflared.exe"
if not defined CF if exist "%USERPROFILE%\cloudflared.exe" set "CF=%USERPROFILE%\cloudflared.exe"
if not defined CF if exist "%~dp0bin\cloudflared.exe" set "CF=%~dp0bin\cloudflared.exe"
exit /b 0
