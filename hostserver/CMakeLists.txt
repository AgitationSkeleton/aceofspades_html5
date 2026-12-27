# The in-browser LAN host: the SpadesX server (GPL-3) built to WebAssembly for a Web Worker.
# Built by scripts/build.sh into build-wasm/host/ (host.js + host.wasm). See docs/LAN-PLAN.md.
cmake_minimum_required(VERSION 3.16)
project(AosHost LANGUAGES C)
if(NOT EMSCRIPTEN)
	message(FATAL_ERROR "hostserver is the browser build of SpadesX: configure it with emcmake")
endif()

set(SX ${CMAKE_CURRENT_SOURCE_DIR}/spadesx)
set(REPO ${CMAKE_CURRENT_SOURCE_DIR}/..)

# json-c (bans and the LAN ping reply use it)
include(FetchContent)
set(BUILD_SHARED_LIBS OFF CACHE BOOL "" FORCE)
set(BUILD_TESTING OFF CACHE BOOL "" FORCE)
set(BUILD_APPS OFF CACHE BOOL "" FORCE)
set(DISABLE_WERROR ON CACHE BOOL "" FORCE)
set(DISABLE_THREAD_LOCAL_STORAGE ON CACHE BOOL "" FORCE)
FetchContent_Declare(jsonc
	GIT_REPOSITORY https://github.com/json-c/json-c
	GIT_TAG json-c-0.17-20230812
	GIT_SHALLOW TRUE)
FetchContent_MakeAvailable(jsonc)
# SpadesX includes <json-c/...>: give it a json-c/ folder with the headers (and json_config.h)
set(JSONC_INC ${CMAKE_BINARY_DIR}/jsonc-include)
file(GLOB JSONC_HEADERS ${jsonc_SOURCE_DIR}/*.h ${jsonc_BINARY_DIR}/*.h)
file(COPY ${JSONC_HEADERS} DESTINATION ${JSONC_INC}/json-c)

file(GLOB_RECURSE SX_SOURCES
	${SX}/Source/Server/*.c
	${SX}/Source/Util/*.c)
list(FILTER SX_SOURCES EXCLUDE REGEX "/Server/(Master|Console)\\.c$")

add_executable(host
	${SX}/Source/Main.c
	${SX_SOURCES}
	${SX}/Extern/libmapvxl/libmapvxl.c
	${SX}/Extern/tomlc99/tomlc99/toml.c
	web/host.c
	web/extras.c
	web/botpath.c
	web/teams.c)
# stock ENet with the browser socket layer (as the game has); library_hostnet.js below
add_library(enet_host STATIC
	${REPO}/deps/enet/callbacks.c
	${REPO}/deps/enet/compress.c
	${REPO}/deps/enet/host.c
	${REPO}/deps/enet/list.c
	${REPO}/deps/enet/packet.c
	${REPO}/deps/enet/peer.c
	${REPO}/deps/enet/protocol.c
	${REPO}/deps/enet/web.c)
target_include_directories(enet_host PUBLIC ${REPO}/deps/enet/include)
target_include_directories(host PRIVATE
	${SX}/Source ${SX}/Extern ${SX}/Extern/tomlc99
	${REPO}/deps/enet/include ${JSONC_INC})
target_compile_options(host PRIVATE -std=gnu11 -fgnu89-inline -include ${CMAKE_CURRENT_SOURCE_DIR}/web/compat.h
	-sUSE_ZLIB=1 -Wno-unused-function -Wno-unused-parameter)
target_link_libraries(host enet_host json-c)
target_link_options(host PRIVATE
	-sUSE_ZLIB=1
	-sENVIRONMENT=worker
	-sMODULARIZE=1 -sEXPORT_NAME=createHost
	-sALLOW_MEMORY_GROWTH=1
	-sINITIAL_MEMORY=67108864
	-sSTACK_SIZE=1048576
	-sFORCE_FILESYSTEM=1
	-sEXIT_RUNTIME=0
	-sINVOKE_RUN=0
	-sEXPORTED_RUNTIME_METHODS=['FS','callMain','ccall']
	-sEXPORTED_FUNCTIONS=['_main','_host_tick','_host_running','_host_players','_host_stop','_host_extras','_host_bots','_host_teams','_host_area','_host_env','_host_rules','_host_v052','_host_peek','_host_test','_host_map_wanted','_host_map_ready']
	--js-library ${CMAKE_CURRENT_SOURCE_DIR}/web/library_hostnet.js)
set_target_properties(host PROPERTIES
	RUNTIME_OUTPUT_DIRECTORY ${REPO}/build-wasm/host
	SUFFIX ".js")
