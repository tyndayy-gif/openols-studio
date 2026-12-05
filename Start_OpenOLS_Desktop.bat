@echo off
chcp 65001 >nul
title OpenOLS Studio — Universal ECU Firmware Editor
cd /d "%~dp0frontend"
echo Запуск десктопного приложения OpenOLS Studio...
start "" "%~dp0frontend\node_modules\electron\dist\electron.exe" "%~dp0frontend"
