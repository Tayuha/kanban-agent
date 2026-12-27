@echo off
setlocal
cd /d "%~dp0.."

if not exist "dist\server\cli.js" goto build
if not exist "dist\web\index.html" goto build
goto run

:build
call npm run build
if errorlevel 1 exit /b %errorlevel%

:run
node "dist\server\cli.js" open %*
