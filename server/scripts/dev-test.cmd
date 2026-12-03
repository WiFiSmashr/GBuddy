@echo off
rem Test server on port 8788 with its own database and short limits, so
rem automated tests don't touch the normal local database on port 8787.
cd /d "%~dp0.."
set "PATH=C:\Program Files\nodejs;%PATH%"
rem Fresh, empty test database on every start.
if exist ".wrangler\test-state" rmdir /s /q ".wrangler\test-state"
call npx wrangler d1 migrations apply gbuddy --local --persist-to .wrangler/test-state || exit /b 1
call npx wrangler dev --local --port 8788 --persist-to .wrangler/test-state --var MIN_HEARTBEAT_SECONDS:1 --var NAME_COOLDOWN_DAYS:0.00002 --var REGISTER_LIMIT_PER_DAY:3 --var LEADERBOARD_CACHE_SECONDS:0
