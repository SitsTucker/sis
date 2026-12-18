@echo off
cd /d "%~dp0"
cmake -S . -B build -G "MinGW Makefiles" -DCMAKE_BUILD_TYPE=Release || goto fail
cmake --build build --clean-first -j 4 || goto fail
echo.
echo Done. Double-click run.bat to start the server.
pause
exit /b 0
:fail
echo.
echo Build failed. Check that cmake and g++ are in your PATH.
pause
exit /b 1
