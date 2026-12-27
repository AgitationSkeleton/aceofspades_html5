#!/bin/bash
# Build the browser game into build-wasm/game/ and assemble the site in dist/.
# Usage (Git Bash, from anywhere):  bash scripts/build.sh [Release|Debug]
# Needs emsdk. Default location: ../../tools/emsdk next to the work folder;
# override with EMSDK=/path/to/emsdk.
set -e
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TYPE="${1:-Release}"
EMSDK="${EMSDK:-$(cd "$ROOT/../../tools/emsdk" 2>/dev/null && pwd)}"
# (CI: emcc on PATH from a setup action; emsdk is three folders up from it)
if [ ! -f "$EMSDK/upstream/emscripten/emcc.py" ] && command -v emcc >/dev/null 2>&1; then
  EMSDK="$(cd "$(dirname "$(command -v emcc)")/../.." && pwd)"
fi
[ -f "$EMSDK/upstream/emscripten/emcc.py" ] || { echo "emsdk not found (set EMSDK)"; exit 1; }

if ls -d "$EMSDK"/node/*/node.exe >/dev/null 2>&1; then
  # Windows (Git Bash): emsdk_env.sh does not set PATH here, so do it by hand
  export EMSDK EM_CONFIG="$EMSDK/.emscripten"
  export EMSDK_NODE="$(ls -d "$EMSDK"/node/* | head -1)/node.exe"
  export EMSDK_PYTHON="$(ls -d "$EMSDK"/python/* | head -1)/python.exe"
  export PATH="$EMSDK:$EMSDK/upstream/emscripten:$(dirname "$EMSDK_NODE"):$(dirname "$EMSDK_PYTHON"):$PATH"
  # the devkitPro MSYS cmake misreads Windows paths; prefer Visual Studio's CMake + Ninja
  VSCM="/c/BuildTools/Common7/IDE/CommonExtensions/Microsoft/CMake"
  [ -x "$VSCM/CMake/bin/cmake.exe" ] && export PATH="$VSCM/CMake/bin:$VSCM/Ninja:$PATH"
elif ! command -v emcc >/dev/null 2>&1; then
  # Linux / macOS (CI): emsdk's own environment
  source "$EMSDK/emsdk_env.sh" >/dev/null
fi

cd "$ROOT"
# (CMAKE_POLICY_VERSION_MINIMUM: CMake 4 refuses fetched libraries that still ask for CMake < 3.5)
emcmake cmake -S . -B build-wasm/cmake -G Ninja -DCMAKE_BUILD_TYPE="$TYPE" -DCMAKE_POLICY_VERSION_MINIMUM=3.5 \
	-DENABLE_GLFW=ON -DENABLE_SDL=OFF -DENABLE_SOUND=ON -DENABLE_RPC=OFF
cmake --build build-wasm/cmake -j "${JOBS:-4}"
# the LAN host: the SpadesX server for a Web Worker (hostserver/)
emcmake cmake -S hostserver -B build-wasm/hostcmake -G Ninja -DCMAKE_BUILD_TYPE="$TYPE" -DCMAKE_POLICY_VERSION_MINIMUM=3.5
cmake --build build-wasm/hostcmake -j "${JOBS:-4}"

# site: page files + game build
rm -rf dist
mkdir -p dist/game
cp -r web/* dist/
cp build-wasm/game/aos.js build-wasm/game/aos.wasm build-wasm/game/aos.data dist/game/
node "$ROOT/scripts/patch-glemu.mjs" dist/game/aos.js   # (fixes to Emscripten's GL emulation)
mkdir -p dist/host/maps
cp build-wasm/host/host.js build-wasm/host/host.wasm dist/host/
cp hostserver/spadesx/Resources/maps/*/*.vxl hostserver/spadesx/Resources/maps/*/*.toml dist/host/maps/
# the game's fonts and logo, for the page menus
mkdir -p dist/assets
cp resources/fonts/Fixedsys.ttf resources/fonts/Terminal.ttf dist/assets/
cp build-wasm/cmake/assets/png/splash.png dist/assets/ 2>/dev/null || true
mkdir -p dist/assets/kv6 && cp build-wasm/cmake/assets/kv6/player{head,torso,arms,leg,dead}.kv6 build-wasm/cmake/assets/kv6/{semi,smg,shotgun,spade,block,grenade}.kv6 dist/assets/kv6/ 2>/dev/null || true
# (Beta 0.52's pickaxe, for its icon in the host's 0.52 rules: resources/kv6/052)
cp resources/kv6/052/pickaxe.kv6 dist/assets/kv6/
# licence texts for the Credits screen (dist/licenses)
node "$ROOT/scripts/licenses.mjs" "$(cd "$EMSDK" && (pwd -W 2>/dev/null || pwd))"
# the source code the site is built from (GPL-3.0: offered from the Credits screen); the committed
# tree, without this deployment's own settings (export-ignore in .gitattributes)
git -C "$ROOT" archive --format=tar.gz --prefix=aceofspades-html5/ -o "$ROOT/dist/source.tar.gz" HEAD
# the offline copy: every file, and a version from their contents (web/sw.js); not the compressed
# copies (the same files, sent compressed by the relay)
( cd dist && find . -type f ! -name precache.js ! -name '*.map' ! -name '*.gz' ! -name '*.br' | sed 's|^\./||' | sort > ../build-wasm/precache.list
  BUILD=$(cat $(cat ../build-wasm/precache.list) | sha1sum | cut -c1-12)
  { echo "self.AOS_BUILD = '$BUILD';"; echo "self.AOS_FILES = ['./',"; sed "s|.*|  '&',|" ../build-wasm/precache.list; echo "];"; } > precache.js
  # (for anything that wants the deployed build without the service worker: never cached)
  echo "{\"build\": \"$BUILD\"}" > version.json )
# Brotli and gzip copies of the bigger files, which the relay sends when the browser takes them
node "$ROOT/scripts/compress.mjs" "$ROOT/dist"
echo "built: $ROOT/dist"
