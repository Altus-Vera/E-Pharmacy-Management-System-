@echo off
title AltusVera Pharmacy - Start All
set SCRIPTS=%~dp0scripts

echo Starting AltusVera Pharmacy System...
echo.

start "Pharmacy API"          cmd /k "%SCRIPTS%\run-api.bat"
timeout /t 8 /nobreak >nul

start "Pharmacy ERP"          cmd /k "%SCRIPTS%\run-erp.bat"
start "Pharmacy POS React"    cmd /k "%SCRIPTS%\run-pos-react.bat"
timeout /t 20 /nobreak >nul

start "Pharmacy POS Desktop"  cmd /k "%SCRIPTS%\run-pos-desktop.bat"

echo.
echo  All services launched:
echo.
echo   API          http://localhost:8000
echo   ERP          http://localhost:5121
echo   POS React    http://localhost:5120
echo   POS Desktop  Electron window opens shortly
echo.
echo  First run: npm install in backend and each frontend folder (see README.md)
echo.
pause
