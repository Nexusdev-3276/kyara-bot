@echo off
setlocal
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js n'est pas installe. Installe-le depuis https://nodejs.org puis relance ce fichier.
  pause
  exit /b 1
)

if not exist node_modules (
  echo Installation des dependances...
  call npm install
  if errorlevel 1 (
    echo Installation impossible.
    pause
    exit /b 1
  )
)

echo Ouverture de Kyara Farm dans le navigateur...
echo (laisse cette fenetre ouverte, Ctrl+C pour arreter)
node ui/server.mjs --open
pause
