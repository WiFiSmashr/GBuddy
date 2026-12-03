@echo off
rem Test server on port 8788 ("test" settings in wrangler.jsonc: short limits,
rem high request limits) with its own database, so automated tests don't touch
rem the normal local database on port 8787.
cd /d "%~dp0.."
set "PATH=C:\Program Files\nodejs;%PATH%"
rem Fresh, empty test database on every start.
if exist ".wrangler\test-state" rmdir /s /q ".wrangler\test-state"
call npx wrangler d1 migrations apply gbuddy --local --env test --persist-to .wrangler/test-state || exit /b 1
call npx wrangler dev --local --env test --port 8788 --persist-to .wrangler/test-state
