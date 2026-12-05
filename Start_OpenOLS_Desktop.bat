@echo off
chcp 65001 >nul
title OpenOLS Studio — Universal ECU Firmware Editor
if exist "%~dp0release\OpenOLS-Studio-win32-x64\OpenOLS_Studio.exe" (
    echo Запуск автономного пакета OpenOLS_Studio.exe...
    start "" "%~dp0release\OpenOLS-Studio-win32-x64\OpenOLS_Studio.exe"
) else (
    cd /d "%~dp0frontend"
    echo Запуск десктопного приложения OpenOLS Studio...
    start "" "%~dp0frontend\node_modules\electron\dist\electron.exe" "%~dp0frontend"
)
