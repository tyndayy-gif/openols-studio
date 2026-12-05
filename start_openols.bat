@echo off
chcp 65001 >nul
title OpenOLS Studio — Universal ECU Calibration Suite
echo ============================================================
echo   Запуск OpenOLS Studio (Electron Desktop + Python FastAPI)
echo ============================================================
cd /d "%~dp0frontend"
call npm run electron:start

