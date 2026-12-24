@echo off
title LAMIC - Instalar Agente do Inventario TI

:: Precisa de administrador: se nao estiver, pede elevacao e reabre (com os mesmos parametros)
net session >nul 2>&1
if %errorlevel% neq 0 (
    powershell -NoProfile -Command "Start-Process -FilePath '%~f0' -ArgumentList '%*' -Verb RunAs"
    exit /b
)

set "PARAM="
if /I "%~1"=="/silencioso" set "PARAM=-Silencioso"

powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0instalar.ps1" %PARAM%

echo.
if /I not "%~1"=="/silencioso" pause
