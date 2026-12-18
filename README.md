# Student Information System: C++ / CMake backend

Replaces `api.php`, `auth.php` and `common.php`. No PHP, MySQL or XAMPP needed.
All libraries are in `third_party/`, so the build works offline.

## Windows (MinGW)
1. Install CMake, and have a 64-bit MinGW-w64 `g++` (posix threads, GCC 9+) in your PATH.
2. Double-click `build.bat`.
3. Double-click `run.bat`. It opens http://localhost:8080/

## Linux / macOS
    cmake -S . -B build
    cmake --build build -j
    ./build/sis_server --db students.db

## Options
    --port 8081            use another port
    --db path/to/file.db   database file (default: next to the executable)
    --host 0.0.0.0         allow other devices on your network (plain HTTP, trusted networks only)
    --import file.json     import students from an "Export JSON" file, then exit

## Moving your data from MySQL
1. In the old PHP version, click **Export JSON**.
2. `build\sis_server.exe --db students.db --import students-2026-12-16.json`
3. Start the server. You create the admin account again on first visit.

## Notes
- All data is in `students.db`. Copy that file to back it up.
- Logins are kept in memory, so restarting the server logs you out.
- If you edit files in `public/`, run the build again to copy them.
- If you previously built with a different compiler or generator, delete `build/` first.
