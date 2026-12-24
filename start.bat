@echo off
echo ============================================
echo   ChiselPDF - Starting Frontend Dev Server
echo ============================================
echo.
cd /d %~dp0frontend
call npm install --silent
start "ChiselPDF Frontend" cmd /k "cd /d %~dp0frontend && npm run dev"

timeout /t 5 /nobreak >nul
start http://localhost:5173
pause
