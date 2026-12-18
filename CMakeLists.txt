cmake_minimum_required(VERSION 3.16)
project(StudentInformationSystem C CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

if(NOT CMAKE_CONFIGURATION_TYPES AND NOT CMAKE_BUILD_TYPE)
    set(CMAKE_BUILD_TYPE Release CACHE STRING "Build type" FORCE)
endif()

find_package(Threads REQUIRED)

add_executable(sis_server
    src/main.cpp
    third_party/sqlite/sqlite3.c
    third_party/bcrypt/crypt_blowfish.c
    third_party/bcrypt/crypt_gensalt.c
)

target_include_directories(sis_server SYSTEM PRIVATE
    third_party/sqlite third_party/bcrypt third_party/httplib third_party/nlohmann
)
target_compile_definitions(sis_server PRIVATE SQLITE_OMIT_LOAD_EXTENSION)
target_link_libraries(sis_server PRIVATE Threads::Threads)

if(WIN32)
    target_compile_definitions(sis_server PRIVATE _WIN32_WINNT=0x0A00)
    target_link_libraries(sis_server PRIVATE ws2_32 bcrypt)
    if(MINGW)
        # self-contained .exe: no libstdc++ / libwinpthread DLLs needed
        target_link_options(sis_server PRIVATE -static)
    endif()
    if(MSVC)
        target_compile_options(sis_server PRIVATE /bigobj /utf-8)
    endif()
endif()

# The website files go next to the executable
add_custom_command(TARGET sis_server POST_BUILD
    COMMAND ${CMAKE_COMMAND} -E copy_directory
            "${CMAKE_CURRENT_SOURCE_DIR}/public" "$<TARGET_FILE_DIR:sis_server>/public"
)
