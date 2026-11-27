@echo off
title Doxy's Media Grabber - Uninstall
choice /C YN /M "Remove the Media Grabber server from this PC"
if errorlevel 2 exit /b
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\uninstall.ps1"
echo.
pause
