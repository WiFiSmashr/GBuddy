@echo off
rem Test server on port 8789 with the REAL request limits (top of
rem wrangler.jsonc), for test/limits.test.mjs. Own fresh database.
cd /d "%~dp0.."
set "PATH=C:\Program Files\nodejs;%PATH%"
if exist ".wrangler\limits-state" rmdir /s /q ".wrangler\limits-state"
call npx wrangler d1 migrations apply gbuddy --local --persist-to .wrangler/limits-state || exit /b 1
call npx wrangler dev --local --port 8789 --persist-to .wrangler/limits-state --var MIN_HEARTBEAT_SECONDS:1
