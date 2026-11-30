@echo off
rem AllMyAgents: de dois cliques para iniciar. Feche esta janela para encerrar.
title AllMyAgents
cd /d "%~dp0"

where node >nul 2>nul || (echo Node.js nao encontrado. Instale em https://nodejs.org e tente de novo. & pause & exit /b 1)

echo Preparando (dependencias e interface)...
call npm install --no-audit --no-fund
if errorlevel 1 (echo Falha no npm install. & pause & exit /b 1)
call npm run build
if errorlevel 1 (echo Falha ao compilar a interface. & pause & exit /b 1)

cd server
:loop
node --import tsx src/index.ts
if %errorlevel%==3 (pause & exit /b 3)
echo.
echo O servidor parou (codigo %errorlevel%). Reiniciando em 5 segundos... feche esta janela para encerrar.
timeout /t 5 /nobreak >nul
goto loop
