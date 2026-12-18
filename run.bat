@echo off
cd /d "%~dp0"
if not exist build\sis_server.exe (
    echo Run build.bat first.
    pause
    exit /b 1
)
start "" http://localhost:8080/
build\sis_server.exe --db students.db
pause
