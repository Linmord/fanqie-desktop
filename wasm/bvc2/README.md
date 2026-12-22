# bvc2 WASM transcoder

Minimal FFmpeg + x264 WebAssembly module for converting VVC/HEVC MP4 sources to H.264/AAC MP4 for native `<video>` playback.

- Input: `/work/in.mp4` (VVC `vvc1/vvcC` or HEVC MP4, AAC audio)
- Output: `/work/out.mp4` (H.264 Main, yuv420p, faststart, AAC copied)
- JS API: `bvc2_transcode(crf, preset)`; `preset` 0/1/2 = ultrafast/superfast/veryfast
- Build output: `public/wasm/bvc2/bvc2-core.js` + `.wasm`

## Build

Requires Emscripten, GNU make, and static WASM builds of x264 (8-bit) and a minimal FFmpeg installed under `D:/tools/wasm-deps`.

```sh
export PATH="/path/to/emsdk/upstream/emscripten:$PATH"
BVC2_DEPS="D:/tools/wasm-deps" ./wasm/bvc2/build.sh
```

FFmpeg is configured with only: `vvc`/`hevc`/`aac` decoders, `aac`/`vvc`/`hevc` parsers, `mov` demuxer, `mp4` muxer, `file` protocol, and `libx264` encoder.

## License

The resulting binary links FFmpeg (LGPL) and x264 (GPLv2+); the combined WASM is distributed under GPLv2+.
