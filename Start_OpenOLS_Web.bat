@echo off
chcp 65001 >nul
title OpenOLS Studio — Web Mode Launcher
echo [1/2] Запуск вычислительного ядра Python FastAPI (порт 18765)...
start "OpenOLS Core Backend" cmd /k "cd /d "%~dp0backend" && set PYTHONPATH=%~dp0backend && .venv\Scripts\python.exe -m uvicorn openols.main:app --host 127.0.0.1 --port 18765"
timeout /t 3 >nul
echo [2/2] Запуск интерфейса OpenOLS Studio (порт 5173)...
start "OpenOLS Frontend UI" cmd /k "cd /d "%~dp0frontend" && npm run dev:vite"
timeout /t 2 >nul
start "" "http://127.0.0.1:5173"
