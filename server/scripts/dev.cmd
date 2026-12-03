@echo off
rem Local server on port 8787 for trying the extension against it.
cd /d "%~dp0.."
set "PATH=C:\Program Files\nodejs;%PATH%"
call npx wrangler d1 migrations apply gbuddy --local || exit /b 1
call npx wrangler dev --local --port 8787
