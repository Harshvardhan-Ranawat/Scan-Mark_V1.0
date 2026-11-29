@echo off
title ScanMark Dev Server
echo ==========================================
echo       Starting ScanMark Dev Server
echo ==========================================
echo.
cd /d "C:\Users\HARSH\OneDrive\Desktop\build-your-dreams-139"

:: Refresh PATH to include Node.js (needed after fresh install / PC reset)
SET "NODE_PATH=C:\Program Files\nodejs"
IF EXIST "%NODE_PATH%\npm.cmd" (
    SET "PATH=%NODE_PATH%;%PATH%"
) ELSE (
    echo ERROR: Node.js not found at %NODE_PATH%
    echo Please install Node.js from https://nodejs.org
    pause
    exit /b 1
)

echo Launching http://localhost:8080 in your browser...
echo.

:: Automatically open browser once server warms up
start "" cmd /c "timeout /t 5 >nul && start http://localhost:8080"

:: Run the Vite dev server
npm.cmd run dev
if %ERRORLEVEL% NEQ 0 (
    echo.
    echo Server stopped or exited with error code %ERRORLEVEL%.
    echo Try running: npm install
)
pause
