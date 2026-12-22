#!/usr/bin/env bash
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
DEPS="${BVC2_DEPS:-D:/tools/wasm-deps-mt}"
OUT="${1:-$ROOT/public/wasm/bvc2}"
mkdir -p "$OUT"

emcc "$HERE/transcode.c" \
  -O3 -msimd128 -pthread \
  -I"$DEPS/ffmpeg/include" \
  -I"$DEPS/x264/include" \
  -L"$DEPS/ffmpeg/lib" \
  -L"$DEPS/x264/lib" \
  -Wl,--start-group -lavformat -lavcodec -lswscale -lavutil -lx264 -Wl,--end-group -lm \
  -sMODULARIZE=1 \
  -sEXPORT_ES6=1 \
  -sEXPORT_NAME=createBvc2Core \
  -sENVIRONMENT=worker \
  -sEXPORTED_FUNCTIONS=_malloc,_free,_bvc2_transcode \
  -sEXPORTED_RUNTIME_METHODS=FS \
  -sALLOW_MEMORY_GROWTH=1 \
  -sINITIAL_MEMORY=134217728 \
  -sMAXIMUM_MEMORY=1073741824 \
  -sSTACK_SIZE=2097152 \
  -sPTHREAD_POOL_SIZE='Math.min(16,Math.max(2,(globalThis.navigator&&globalThis.navigator.hardwareConcurrency)||4))' \
  -sFILESYSTEM=1 \
  -sFORCE_FILESYSTEM=1 \
  -o "$OUT/bvc2-core.js"

ls -lh "$OUT"/bvc2-core.*
