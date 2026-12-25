# bvc2 WASM transcoder

Minimal FFmpeg + x264 WebAssembly module for converting VVC/HEVC MP4 sources to H.264/AAC MP4 for native `<video>` playback.

## 离线整集转码（兼容旧接口）

- 输入：`/work/in.mp4`（VVC `vvc1/vvcC` 或 HEVC MP4，AAC 音频）
- 输出：`/work/out.mp4`（H.264 Main，yuv420p，`+faststart`，AAC 直接 copy）
- JS API：`_bvc2_transcode(crf, preset, decoderThreads, encoderThreads)`；`preset` 0/1/2 = ultrafast/superfast/veryfast
- 编译产物：`public/wasm/bvc2/bvc2-core.js` + `bvc2-core.wasm`

## 流式转码（fMP4 + MSE 边转边播）

输入通过自定义 `AVIOContext` 从 JS 注入的 256 KiB 页缓存读取（CJS 侧维护 32 MiB、LRU 页表），输出通过自定义 `AVIOContext` 写入 C 内缓冲区，muxer 使用
`+empty_moov+default_base_moof+frag_keyframe` 产出 fragmented MP4（init = `ftyp+moov`，media = `moof+mdat`）。
C 侧不会阻塞等待网络：缺页时记录 need 区间并返回 `STREAM_RC_NEED_INPUT`，由 Worker 的异步 pump 循环拉取 Range 后重试。

导出接口（`build.sh` 的 `-sEXPORTED_FUNCTIONS`）：

- `bvc2_stream_open(totalSize, crf, preset, decoderThreads, encoderThreads, startSeconds)` → `0` 打开成功 / `1` 需要输入数据（先 `provide` 后重试）/ `2` 已完成 / `<0` 失败。`startSeconds > 0` 先 `av_seek_frame`；传入负值（`-startSeconds`）表示跳过 seek、从头解码并丢弃目标时间之前的帧（open GOP VVC 安全回退）。
- `bvc2_stream_provide(ptr, len, startOffset)`：把一段文件字节拷入 C 输入页缓存（JS 通过 `_malloc` + `HEAPU8.set` 提供）。
- `bvc2_stream_pump(budgetMs)` → `0` 继续 / `1` 需要输入区间 / `2` 转码完成 / `<0` 失败。
- `bvc2_stream_need_start()` / `bvc2_stream_need_end()`：最近一次缺页请求的文件字节区间。
- `bvc2_stream_output_ptr()` / `bvc2_stream_output_len()` / `bvc2_stream_output_consume(n)`：取走 C 输出缓冲中已写出的 fMP4 字节。
- `bvc2_stream_duration()` / `bvc2_stream_position()` / `bvc2_stream_width()` / `bvc2_stream_height()` / `bvc2_stream_has_audio()`：流信息与进度。
- `bvc2_stream_close()`：释放流上下文与输入/输出缓存。

编码参数：默认 CRF 27、ultrafast、`tune=zerolatency`、`max_b_frames=0`、GOP≈2s，AAC 直接 copy；`avcC` 中的 profile/compat/level 与音轨由前端 `parseFmp4InitInfo` 解析成 MSE codec 字符串。
转码完整结束后的 fMP4 字节流可直接作为整集缓存上传（MSE 与原生 `<video>` 均可播）。

## Build

Requires Emscripten, GNU make, and static WASM builds of x264 (8-bit) and a minimal FFmpeg installed under `D:/tools/wasm-deps-mt` (override with `BVC2_DEPS`).

```sh
export PATH="/path/to/emsdk/upstream/emscripten:$PATH"
BVC2_DEPS="D:/tools/wasm-deps-mt" ./wasm/bvc2/build.sh
```

FFmpeg is configured with only: `vvc`/`hevc`/`aac` decoders, `aac`/`vvc`/`hevc` parsers, `mov` demuxer, `mp4` muxer, `file` protocol, and `libx264` encoder. Pthreads + SharedArrayBuffer are required; the host page must send COOP `same-origin` / COEP `credentialless` headers.

## License

The resulting binary links FFmpeg (LGPL) and x264 (GPLv2+); the combined WASM is distributed under GPLv2+.
