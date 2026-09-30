@echo off
title ScanMark Dev Server
echo ==========================================
echo       Starting ScanMark Dev Server
echo ==========================================
echo.
cd /d "C:\Users\HARSH\OneDrive\Desktop\build-your-dreams-139"
echo Launching http://localhost:8080 in your browser...
echo.

:: Automatically open browser once server warms up
start "" cmd /c "timeout /t 3 >nul && start http://localhost:8080"

:: Run the Vite dev server
npm run dev
if %ERRORLEVEL% NEQ 0 (
    echo.
    echo Server stopped or exited.
)
pause
