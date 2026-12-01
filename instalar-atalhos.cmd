@echo off
rem Cria atalhos do AllMyAgents: area de trabalho + iniciar junto com o Windows (minimizado).
cd /d "%~dp0"
set "ALVO=%~dp0iniciar.cmd"
powershell -NoProfile -ExecutionPolicy Bypass -Command "$w=New-Object -ComObject WScript.Shell; foreach($d in @([Environment]::GetFolderPath(Desktop),[Environment]::GetFolderPath(Startup))){ $s=$w.CreateShortcut((Join-Path $d AllMyAgents.lnk)); $s.TargetPath=$env:ALVO; $s.WorkingDirectory=(Split-Path $env:ALVO); $s.WindowStyle=7; $s.Save() }"
if errorlevel 1 (echo Nao consegui criar os atalhos. & pause & exit /b 1)
echo.
echo Pronto! O AllMyAgents agora:
echo  - tem um atalho na area de trabalho
echo  - inicia sozinho (minimizado) quando o Windows liga
echo.
echo Para desfazer o inicio automatico: Win+R, digite shell:startup e apague o atalho AllMyAgents.
pause
