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
  -sEXPORTED_FUNCTIONS=_malloc,_free,_bvc2_transcode,_bvc2_stream_open,_bvc2_stream_pump,_bvc2_stream_provide,_bvc2_stream_need_start,_bvc2_stream_need_end,_bvc2_stream_output_ptr,_bvc2_stream_output_len,_bvc2_stream_output_consume,_bvc2_stream_duration,_bvc2_stream_position,_bvc2_stream_width,_bvc2_stream_height,_bvc2_stream_has_audio,_bvc2_stream_close \
  -sEXPORTED_RUNTIME_METHODS=FS,HEAPU8,ccall \
  -sALLOW_MEMORY_GROWTH=1 \
  -sINITIAL_MEMORY=134217728 \
  -sMAXIMUM_MEMORY=1073741824 \
  -sSTACK_SIZE=2097152 \
  -sPTHREAD_POOL_SIZE='Math.min(16,Math.max(2,(globalThis.navigator&&globalThis.navigator.hardwareConcurrency)||4))' \
  -sFILESYSTEM=1 \
  -sFORCE_FILESYSTEM=1 \
  -o "$OUT/bvc2-core.js"

ls -lh "$OUT"/bvc2-core.*
