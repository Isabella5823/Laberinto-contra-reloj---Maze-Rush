@echo off
setlocal
cd /d "%~dp0"

where node >nul 2>&1
if errorlevel 1 goto no_node

start "" /B node servidor.js

for /L %%i in (1,1,30) do (
    node -e "fetch('http://127.0.0.1:3000/api/ranking').then(response=>process.exit(response.ok?0:1)).catch(()=>process.exit(1))" >nul 2>&1
    if not errorlevel 1 goto abrir_pagina
    ping 127.0.0.1 -n 2 >nul
)

echo No se pudo iniciar MAZE RUSH. Revisa los mensajes de Node.js en esta ventana.
pause
exit /b 1

:abrir_pagina
start "" "http://127.0.0.1:3000"
echo MAZE RUSH esta abierto en http://127.0.0.1:3000
echo Deja esta ventana abierta mientras juegas. Presiona Ctrl+C para detener el servidor.
pause
goto :eof

:no_node
echo No se encontro Node.js. Instala Node.js 22.5 o superior para iniciar MAZE RUSH.
pause
