@echo off
title LAMIC - Remover Agente do Inventario TI

net session >nul 2>&1
if %errorlevel% neq 0 (
    powershell -NoProfile -Command "Start-Process -FilePath '%~f0' -Verb RunAs"
    exit /b
)

schtasks /Delete /TN "LAMIC Agente TI" /F >nul 2>&1
rmdir /S /Q "%ProgramData%\LamicAgente" >nul 2>&1

echo.
echo  Agente removido deste PC (%COMPUTERNAME%).
echo  Os dados antigos dele continuam no Firebase ate serem apagados pelo sistema.
echo.
pause
