cmake_minimum_required(VERSION 3.16)
project(chronopulse_target VERSION 1.0.0 LANGUAGES C)

set(CMAKE_C_STANDARD 17)
set(CMAKE_C_STANDARD_REQUIRED ON)

include_directories(${CMAKE_CURRENT_SOURCE_DIR}/include)

set(TARGETS_LIST
    resmgr_brake_actuator
    aeb_brake_controller
    radar_isr_pulser
    ivi_cpu_storm
    chronopulse_agent
)

foreach(BIN_NAME IN LISTS TARGETS_LIST)
    add_executable(${BIN_NAME} src/${BIN_NAME}.c)
    if(QNXNTO)
        target_link_libraries(${BIN_NAME} PRIVATE slog2)
    else()
        find_package(Threads REQUIRED)
        target_link_libraries(${BIN_NAME} PRIVATE Threads::Threads)
    endif()
endforeach()
