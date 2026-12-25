#include <emscripten.h>
#include <emscripten/threading.h>

#include <libavcodec/avcodec.h>
#include <libavformat/avformat.h>
#include <libavutil/avutil.h>
#include <libavutil/dict.h>
#include <libavutil/opt.h>
#include <libavutil/pixfmt.h>
#include <libswscale/swscale.h>

#include <stdio.h>
#include <string.h>

#define INPUT_PATH "/work/in.mp4"
#define OUTPUT_PATH "/work/out.mp4"

EM_JS(void, bvc2_report_progress, (double fraction, double seconds, double duration), {
  const cb = globalThis.__bvc2Progress;
  if (typeof cb === 'function') cb(fraction, seconds, duration);
});

static const char *preset_name(int preset) {
  switch (preset) {
    case 1:
      return "superfast";
    case 2:
      return "veryfast";
    default:
      return "ultrafast";
  }
}

static int log_error(const char *where, int err) {
  char message[AV_ERROR_MAX_STRING_SIZE] = {0};
  av_strerror(err, message, sizeof(message));
  fprintf(stderr, "[bvc2] %s: %s (%d)\n", where, message, err);
  return err < 0 ? err : -1;
}

typedef struct Bvc2Transcoder {
  AVFormatContext *input;
  AVFormatContext *output;
  AVCodecContext *decoder;
  AVCodecContext *encoder;
  AVFrame *decoded;
  AVFrame *encoded;
  AVPacket *input_packet;
  AVPacket *output_packet;
  AVPacket *audio_packet;
  struct SwsContext *scaler;
  AVStream *video_out;
  AVStream *audio_out;
  int video_stream;
  int audio_stream;
  int encoded_input_format;
  int encoded_input_width;
  int encoded_input_height;
  int64_t encoded_frames;
  double duration;
  double last_progress;
  int last_percent;
  int failed;
} Bvc2Transcoder;

static int write_encoded_packets(Bvc2Transcoder *t) {
  for (;;) {
    int ret = avcodec_receive_packet(t->encoder, t->output_packet);
    if (ret == AVERROR(EAGAIN) || ret == AVERROR_EOF) return 0;
    if (ret < 0) return ret;

    t->output_packet->stream_index = t->video_out->index;
    av_packet_rescale_ts(t->output_packet, t->encoder->time_base, t->video_out->time_base);
    t->output_packet->pos = -1;
    ret = av_interleaved_write_frame(t->output, t->output_packet);
    av_packet_unref(t->output_packet);
    if (ret < 0) return ret;
  }
}

static int encode_decoded_frame(Bvc2Transcoder *t) {
  AVFrame *src = t->decoded;
  AVFrame *dst = t->encoded;
  AVStream *video_in = t->input->streams[t->video_stream];

  if (src->format != t->encoded_input_format ||
      src->width != t->encoded_input_width ||
      src->height != t->encoded_input_height) {
    t->scaler = sws_getCachedContext(
        t->scaler,
        src->width,
        src->height,
        (enum AVPixelFormat)src->format,
        t->encoder->width,
        t->encoder->height,
        t->encoder->pix_fmt,
        SWS_BILINEAR,
        NULL,
        NULL,
        NULL);
    if (!t->scaler) return AVERROR(ENOMEM);
    t->encoded_input_format = src->format;
    t->encoded_input_width = src->width;
    t->encoded_input_height = src->height;
  }

  int ret = av_frame_make_writable(dst);
  if (ret < 0) return ret;
  sws_scale(
      t->scaler,
      (const uint8_t *const *)src->data,
      src->linesize,
      0,
      src->height,
      dst->data,
      dst->linesize);

  int64_t pts = src->best_effort_timestamp;
  if (pts == AV_NOPTS_VALUE) pts = src->pts;
  if (pts == AV_NOPTS_VALUE) {
    pts = av_rescale_q(
        t->encoded_frames,
        (AVRational){1, t->encoder->framerate.num ? t->encoder->framerate.num : 25},
        (AVRational){t->encoder->framerate.den ? t->encoder->framerate.den : 1, 1});
  }
  dst->pts = av_rescale_q(pts, video_in->time_base, t->encoder->time_base);
  dst->pict_type = AV_PICTURE_TYPE_NONE;
  t->encoded_frames++;

  ret = avcodec_send_frame(t->encoder, dst);
  if (ret < 0) return ret;
  ret = write_encoded_packets(t);
  if (ret < 0) return ret;

  double seconds = dst->pts * av_q2d(t->encoder->time_base);
  if (!(seconds >= 0) || seconds != seconds) seconds = 0;
  double fraction = t->duration > 0 ? seconds / t->duration : 0;
  if (fraction < 0) fraction = 0;
  if (fraction > 0.995) fraction = 0.995;
  int percent = (int)(fraction * 100);
  if (seconds - t->last_progress >= 0.35 || percent != t->last_percent) {
    t->last_progress = seconds;
    t->last_percent = percent;
    bvc2_report_progress(fraction, seconds, t->duration);
  }
  return 0;
}

static int drain_decoder(Bvc2Transcoder *t) {
  for (;;) {
    int ret = avcodec_receive_frame(t->decoder, t->decoded);
    if (ret == AVERROR(EAGAIN) || ret == AVERROR_EOF) return 0;
    if (ret < 0) return ret;
    ret = encode_decoded_frame(t);
    av_frame_unref(t->decoded);
    if (ret < 0) return ret;
  }
}

static int open_output(
    Bvc2Transcoder *t,
    AVStream *video_in,
    const AVCodecContext *decoder,
    int crf,
    int preset,
    int encoder_threads) {
  int ret = 0;
  AVStream *audio_in = t->audio_stream >= 0 ? t->input->streams[t->audio_stream] : NULL;
  const AVCodec *encoder_codec = avcodec_find_encoder_by_name("libx264");
  if (!encoder_codec) return AVERROR_ENCODER_NOT_FOUND;

  t->encoder = avcodec_alloc_context3(encoder_codec);
  if (!t->encoder) return AVERROR(ENOMEM);
  t->encoder->width = video_in->codecpar->width;
  t->encoder->height = video_in->codecpar->height;
  AVRational frame_rate = av_guess_frame_rate(t->input, video_in, NULL);
  if (frame_rate.num <= 0 || frame_rate.den <= 0) frame_rate = (AVRational){25, 1};
  t->encoder->framerate = frame_rate;
  t->encoder->time_base = av_inv_q(frame_rate);
  t->encoder->thread_count = encoder_threads;
  t->encoder->thread_type = FF_THREAD_FRAME;
  t->encoder->pix_fmt = AV_PIX_FMT_YUV420P;
  t->encoder->gop_size = (int)(av_q2d(frame_rate) * 2.0 + 0.5);
  if (t->encoder->gop_size < 25) t->encoder->gop_size = 25;
  t->encoder->max_b_frames = 0;
  t->encoder->flags |= AV_CODEC_FLAG_GLOBAL_HEADER;
  t->encoder->color_range = decoder->color_range;
  t->encoder->colorspace = decoder->colorspace;
  t->encoder->color_primaries = decoder->color_primaries;
  t->encoder->color_trc = decoder->color_trc;

  ret = av_opt_set(t->encoder->priv_data, "preset", preset_name(preset), 0);
  if (ret < 0) return ret;
  ret = av_opt_set(t->encoder->priv_data, "tune", "zerolatency", 0);
  if (ret < 0) return ret;
  ret = av_opt_set_int(t->encoder->priv_data, "crf", crf, 0);
  if (ret < 0) return ret;
  ret = av_opt_set(
      t->encoder->priv_data,
      "x264opts",
      "sliced-threads=0:lookahead-threads=1",
      0);
  if (ret < 0) return ret;
  ret = avcodec_open2(t->encoder, encoder_codec, NULL);
  if (ret < 0) return ret;

  ret = avformat_alloc_output_context2(&t->output, NULL, "mp4", OUTPUT_PATH);
  if (ret < 0) return ret;
  t->video_out = avformat_new_stream(t->output, NULL);
  if (!t->video_out) return AVERROR(ENOMEM);
  ret = avcodec_parameters_from_context(t->video_out->codecpar, t->encoder);
  if (ret < 0) return ret;
  t->video_out->time_base = t->encoder->time_base;

  if (audio_in && audio_in->codecpar->codec_id == AV_CODEC_ID_AAC) {
    t->audio_out = avformat_new_stream(t->output, NULL);
    if (!t->audio_out) return AVERROR(ENOMEM);
    ret = avcodec_parameters_copy(t->audio_out->codecpar, audio_in->codecpar);
    if (ret < 0) return ret;
    t->audio_out->codecpar->codec_tag = 0;
    t->audio_out->time_base = audio_in->time_base;
  }

  av_dict_copy(&t->output->metadata, t->input->metadata, 0);
  if (!(t->output->oformat->flags & AVFMT_NOFILE)) {
    ret = avio_open(&t->output->pb, OUTPUT_PATH, AVIO_FLAG_WRITE);
    if (ret < 0) return ret;
  }

  AVDictionary *mux_options = NULL;
  av_dict_set(&mux_options, "movflags", "+faststart", 0);
  ret = avformat_write_header(t->output, &mux_options);
  av_dict_free(&mux_options);
  if (ret < 0) return ret;

  t->encoded = av_frame_alloc();
  if (!t->encoded) return AVERROR(ENOMEM);
  t->encoded->format = t->encoder->pix_fmt;
  t->encoded->width = t->encoder->width;
  t->encoded->height = t->encoder->height;
  ret = av_frame_get_buffer(t->encoded, 0);
  if (ret < 0) return ret;
  return 0;
}

EMSCRIPTEN_KEEPALIVE
int bvc2_transcode(int crf, int preset, int decoder_threads, int encoder_threads) {
  av_log_set_level(AV_LOG_ERROR);
  if (crf < 18) crf = 18;
  if (crf > 35) crf = 35;
  int max_threads = emscripten_num_logical_cores();
  if (max_threads < 2) max_threads = 2;
  if (max_threads > 16) max_threads = 16;
  if (decoder_threads < 1) decoder_threads = 1;
  if (decoder_threads > max_threads - 1) decoder_threads = max_threads - 1;
  if (encoder_threads < 1) encoder_threads = 1;
  if (encoder_threads > max_threads - decoder_threads) {
    encoder_threads = max_threads - decoder_threads;
  }
  remove(OUTPUT_PATH);

  Bvc2Transcoder t;
  memset(&t, 0, sizeof(t));
  t.video_stream = -1;
  t.audio_stream = -1;
  t.encoded_input_format = -1;
  t.last_percent = -1;
  int ret = 0;

  ret = avformat_open_input(&t.input, INPUT_PATH, NULL, NULL);
  if (ret < 0) return log_error("open input", ret);
  ret = avformat_find_stream_info(t.input, NULL);
  if (ret < 0) return log_error("stream info", ret);

  t.video_stream = av_find_best_stream(t.input, AVMEDIA_TYPE_VIDEO, -1, -1, NULL, 0);
  if (t.video_stream < 0) return log_error("video stream", t.video_stream);
  t.audio_stream = av_find_best_stream(t.input, AVMEDIA_TYPE_AUDIO, -1, -1, NULL, 0);

  AVStream *video_in = t.input->streams[t.video_stream];
  const AVCodec *decoder_codec = avcodec_find_decoder(video_in->codecpar->codec_id);
  if (!decoder_codec) return log_error("vvc decoder", AVERROR_DECODER_NOT_FOUND);
  t.decoder = avcodec_alloc_context3(decoder_codec);
  if (!t.decoder) return log_error("decoder alloc", AVERROR(ENOMEM));
  t.decoder->pkt_timebase = video_in->time_base;
  t.decoder->thread_count = decoder_threads;
  t.decoder->thread_type = 0;
  ret = avcodec_parameters_to_context(t.decoder, video_in->codecpar);
  if (ret < 0) return log_error("decoder params", ret);
  ret = avcodec_open2(t.decoder, decoder_codec, NULL);
  if (ret < 0) return log_error("open decoder", ret);

  if (video_in->codecpar->width <= 0 || video_in->codecpar->height <= 0) {
    return log_error("video dimensions", AVERROR_INVALIDDATA);
  }
  t.duration = t.input->duration > 0 ? (double)t.input->duration / AV_TIME_BASE : 0;
  if (t.duration <= 0 && video_in->duration > 0) t.duration = video_in->duration * av_q2d(video_in->time_base);

  ret = open_output(&t, video_in, t.decoder, crf, preset, encoder_threads);
  if (ret < 0) return log_error("open output", ret);

  t.decoded = av_frame_alloc();
  t.input_packet = av_packet_alloc();
  t.output_packet = av_packet_alloc();
  t.audio_packet = av_packet_alloc();
  if (!t.decoded || !t.input_packet || !t.output_packet || !t.audio_packet) {
    return log_error("packet alloc", AVERROR(ENOMEM));
  }

  bvc2_report_progress(0, 0, t.duration);
  for (;;) {
    ret = av_read_frame(t.input, t.input_packet);
    if (ret == AVERROR_EOF) {
      ret = 0;
      break;
    }
    if (ret < 0) break;

    if (t.input_packet->stream_index == t.video_stream) {
      ret = avcodec_send_packet(t.decoder, t.input_packet);
      if (ret == AVERROR(EAGAIN)) {
        ret = drain_decoder(&t);
        if (ret >= 0) ret = avcodec_send_packet(t.decoder, t.input_packet);
      }
      if (ret < 0) break;
      ret = drain_decoder(&t);
    } else if (t.audio_out && t.input_packet->stream_index == t.audio_stream) {
      av_packet_ref(t.audio_packet, t.input_packet);
      av_packet_rescale_ts(
          t.audio_packet,
          t.input->streams[t.audio_stream]->time_base,
          t.audio_out->time_base);
      t.audio_packet->stream_index = t.audio_out->index;
      t.audio_packet->pos = -1;
      ret = av_interleaved_write_frame(t.output, t.audio_packet);
      av_packet_unref(t.audio_packet);
    }
    av_packet_unref(t.input_packet);
    if (ret < 0) break;
  }

  if (ret >= 0) {
    ret = avcodec_send_packet(t.decoder, NULL);
    if (ret >= 0) ret = drain_decoder(&t);
  }
  if (ret >= 0) {
    ret = avcodec_send_frame(t.encoder, NULL);
    if (ret >= 0) ret = write_encoded_packets(&t);
  }
  if (ret >= 0) ret = av_write_trailer(t.output);
  if (ret >= 0) bvc2_report_progress(1, t.duration, t.duration);

  av_packet_free(&t.audio_packet);
  av_packet_free(&t.output_packet);
  av_packet_free(&t.input_packet);
  av_frame_free(&t.decoded);
  av_frame_free(&t.encoded);
  sws_freeContext(t.scaler);
  if (t.output) {
    if (t.output->pb) avio_closep(&t.output->pb);
    avformat_free_context(t.output);
  }
  avcodec_free_context(&t.encoder);
  avcodec_free_context(&t.decoder);
  avformat_close_input(&t.input);
  return ret;
}

/* ------------------------------------------------------------------------- */
/* Streaming transcode: pull input via JS-provided page cache + fMP4 output.  */
/* ------------------------------------------------------------------------- */

#define STREAM_PAGE_SIZE (256 * 1024)
#define STREAM_PAGE_SLOTS 128 /* 32 MiB input page cache */
#define STREAM_GATE_BYTES (1024 * 1024)
#define STREAM_IO_BUF_SIZE 65536
#define STREAM_MAX_OUTPUT (512 * 1024 * 1024)

#define STREAM_RC_CONTINUE 0
#define STREAM_RC_NEED_INPUT 1
#define STREAM_RC_DONE 2

enum {
  STREAM_PHASE_OPEN = 1,
  STREAM_PHASE_PUMP = 2,
  STREAM_PHASE_DONE = 3,
  STREAM_PHASE_ERROR = 4,
};

typedef struct {
  int used;
  int64_t page_index;
  int32_t len;
  uint64_t stamp;
} StreamPageSlot;

typedef struct {
  uint8_t *data;
  StreamPageSlot slots[STREAM_PAGE_SLOTS];
  uint64_t clock;
} StreamInputCache;

typedef struct {
  uint8_t *data;
  size_t len;
  size_t cap;
  size_t off;
} StreamOutBuf;

typedef struct Bvc2Stream {
  int phase;
  int crf;
  int preset;
  int decoder_threads;
  int encoder_threads;
  double start_seconds;
  int64_t total_size;
  int64_t in_pos;
  int need_set;
  int64_t need_start;
  int64_t need_end;

  StreamInputCache cache;
  StreamOutBuf out;

  AVIOContext *in_pb;
  uint8_t *in_io_buf;
  AVFormatContext *input;
  AVFormatContext *output;
  AVIOContext *out_pb;
  uint8_t *out_io_buf;
  AVCodecContext *decoder;
  AVCodecContext *encoder;
  AVFrame *decoded;
  AVFrame *encoded;
  AVPacket *input_packet;
  AVPacket *output_packet;
  AVPacket *audio_packet;
  struct SwsContext *scaler;
  AVStream *video_out;
  AVStream *audio_out;
  int video_stream;
  int audio_stream;
  int encoded_input_format;
  int encoded_input_width;
  int encoded_input_height;
  int64_t encoded_frames;
  double duration;
  double position;
  int eof_stage;
  int video_started;
  int audio_started;
  int force_next_keyframe;
  int skip_from_start;
} Bvc2Stream;

static Bvc2Stream *g_stream = NULL;

static int stream_clamp_int(int value, int low, int high) {
  if (value < low) return low;
  if (value > high) return high;
  return value;
}

static int64_t stream_min_i64(int64_t a, int64_t b) { return a < b ? a : b; }
static int64_t stream_max_i64(int64_t a, int64_t b) { return a > b ? a : b; }

static void stream_cache_init(StreamInputCache *c) {
  memset(c, 0, sizeof(*c));
  c->data = (uint8_t *)av_malloc((size_t)STREAM_PAGE_SIZE * STREAM_PAGE_SLOTS);
}

static void stream_cache_free(StreamInputCache *c) {
  if (c->data) av_free(c->data);
  c->data = NULL;
  memset(c->slots, 0, sizeof(c->slots));
}

static StreamPageSlot *stream_cache_find(StreamInputCache *c, int64_t page_index) {
  for (int i = 0; i < STREAM_PAGE_SLOTS; i++) {
    if (c->slots[i].used && c->slots[i].page_index == page_index) {
      c->slots[i].stamp = ++c->clock;
      return &c->slots[i];
    }
  }
  return NULL;
}

static StreamPageSlot *stream_cache_alloc(StreamInputCache *c, int64_t page_index) {
  StreamPageSlot *slot = stream_cache_find(c, page_index);
  if (slot) return slot;
  int victim = -1;
  uint64_t oldest = (uint64_t)-1;
  for (int i = 0; i < STREAM_PAGE_SLOTS; i++) {
    if (!c->slots[i].used) {
      victim = i;
      break;
    }
    if (c->slots[i].stamp < oldest) {
      oldest = c->slots[i].stamp;
      victim = i;
    }
  }
  if (victim < 0) victim = 0;
  slot = &c->slots[victim];
  slot->used = 1;
  slot->page_index = page_index;
  slot->len = 0;
  slot->stamp = ++c->clock;
  return slot;
}

static uint8_t *stream_slot_data(StreamInputCache *c, StreamPageSlot *slot) {
  size_t index = (size_t)(slot - c->slots);
  return c->data + index * STREAM_PAGE_SIZE;
}

/* [start, end) must be fully covered by cached pages. */
static int stream_cache_ready(StreamInputCache *c, int64_t start, int64_t end) {
  if (start >= end) return 1;
  int64_t first_page = start / STREAM_PAGE_SIZE;
  int64_t last_page = (end - 1) / STREAM_PAGE_SIZE;
  for (int64_t page = first_page; page <= last_page; page++) {
    StreamPageSlot *slot = stream_cache_find(c, page);
    if (!slot) return 0;
    int64_t page_start = page * STREAM_PAGE_SIZE;
    int64_t need_end = stream_min_i64(end, page_start + STREAM_PAGE_SIZE);
    int32_t need_len = (int32_t)(need_end - page_start);
    if (slot->len < need_len) return 0;
  }
  return 1;
}

static void stream_out_append(StreamOutBuf *b, const uint8_t *data, size_t len) {
  if (b->len + len > STREAM_MAX_OUTPUT) return;
  if (b->len + len > b->cap) {
    size_t next = b->cap ? b->cap : 262144;
    while (next < b->len + len) next *= 2;
    if (next > STREAM_MAX_OUTPUT) next = STREAM_MAX_OUTPUT;
    uint8_t *grown = (uint8_t *)av_realloc(b->data, next);
    if (!grown) return;
    b->data = grown;
    b->cap = next;
  }
  memcpy(b->data + b->len, data, len);
  b->len += len;
}

static void stream_out_clear(StreamOutBuf *b) {
  b->len = 0;
  b->off = 0;
}

static int stream_read_packet(void *opaque, uint8_t *buf, int size) {
  Bvc2Stream *s = (Bvc2Stream *)opaque;
  if (s->in_pos >= s->total_size) return AVERROR_EOF;
  int64_t avail = s->total_size - s->in_pos;
  if ((int64_t)size > avail) size = (int)avail;
  if (size <= 0) return AVERROR_EOF;
  if (!stream_cache_ready(&s->cache, s->in_pos, s->in_pos + size)) {
    s->need_set = 1;
    s->need_start = s->in_pos;
    s->need_end = s->in_pos + size;
    return AVERROR(EAGAIN);
  }
  int64_t pos = s->in_pos;
  int remaining = size;
  uint8_t *dst = buf;
  while (remaining > 0) {
    int64_t page = pos / STREAM_PAGE_SIZE;
    int32_t in_page = (int32_t)(pos % STREAM_PAGE_SIZE);
    int32_t take = (int32_t)stream_min_i64(remaining, STREAM_PAGE_SIZE - in_page);
    StreamPageSlot *slot = stream_cache_find(&s->cache, page);
    if (!slot) {
      s->need_set = 1;
      s->need_start = pos;
      s->need_end = pos + remaining;
      return AVERROR(EAGAIN);
    }
    memcpy(dst, stream_slot_data(&s->cache, slot) + in_page, take);
    pos += take;
    dst += take;
    remaining -= take;
  }
  s->in_pos += size;
  return size;
}

static int64_t stream_seek_cb(void *opaque, int64_t offset, int whence) {
  Bvc2Stream *s = (Bvc2Stream *)opaque;
  if (whence == AVSEEK_SIZE) return s->total_size;
  int64_t base = 0;
  whence &= ~AVSEEK_FORCE;
  if (whence == SEEK_SET) base = 0;
  else if (whence == SEEK_CUR) base = s->in_pos;
  else if (whence == SEEK_END) base = s->total_size;
  else return -1;
  int64_t target = base + offset;
  if (target < 0) target = 0;
  if (target > s->total_size) target = s->total_size;
  s->in_pos = target;
  return target;
}

static int stream_write_packet(void *opaque, const uint8_t *buf, int size) {
  Bvc2Stream *s = (Bvc2Stream *)opaque;
  if (size <= 0) return size;
  if (s->out.len + (size_t)size > STREAM_MAX_OUTPUT) return AVERROR(ENOMEM);
  stream_out_append(&s->out, buf, (size_t)size);
  return size;
}

static void stream_free_attempt(Bvc2Stream *s) {
  av_packet_free(&s->audio_packet);
  av_packet_free(&s->output_packet);
  av_packet_free(&s->input_packet);
  av_frame_free(&s->decoded);
  av_frame_free(&s->encoded);
  if (s->scaler) {
    sws_freeContext(s->scaler);
    s->scaler = NULL;
  }
  if (s->output) {
    avformat_free_context(s->output);
    s->output = NULL;
  }
  if (s->out_pb) {
    av_freep(&s->out_pb->buffer);
    avio_context_free(&s->out_pb);
    s->out_pb = NULL;
  }
  if (s->input) {
    avformat_close_input(&s->input);
    s->input = NULL;
  }
  if (s->in_pb) {
    av_freep(&s->in_pb->buffer);
    avio_context_free(&s->in_pb);
    s->in_pb = NULL;
  }
  s->in_io_buf = NULL;
  s->out_io_buf = NULL;
  avcodec_free_context(&s->encoder);
  avcodec_free_context(&s->decoder);
  s->video_out = NULL;
  s->audio_out = NULL;
  s->video_stream = -1;
  s->audio_stream = -1;
  s->encoded_input_format = -1;
  s->encoded_input_width = 0;
  s->encoded_input_height = 0;
  s->encoded_frames = 0;
  s->eof_stage = 0;
  s->video_started = 0;
  s->audio_started = 0;
  s->force_next_keyframe = 0;
}

static void stream_reset_stream_state(Bvc2Stream *s) {
  stream_free_attempt(s);
  stream_out_clear(&s->out);
  s->in_pos = 0;
  s->need_set = 0;
  s->duration = 0;
  s->position = 0;
}

static int stream_write_encoded_packets(Bvc2Stream *s) {
  for (;;) {
    int ret = avcodec_receive_packet(s->encoder, s->output_packet);
    if (ret == AVERROR(EAGAIN) || ret == AVERROR_EOF) return 0;
    if (ret < 0) return ret;
    s->output_packet->stream_index = s->video_out->index;
    av_packet_rescale_ts(s->output_packet, s->encoder->time_base, s->video_out->time_base);
    s->output_packet->pos = -1;
    ret = av_interleaved_write_frame(s->output, s->output_packet);
    av_packet_unref(s->output_packet);
    if (ret < 0) return ret;
    if (s->output->pb) avio_flush(s->output->pb);
  }
}

static int stream_encode_decoded_frame(Bvc2Stream *s) {
  AVFrame *src = s->decoded;
  AVFrame *dst = s->encoded;
  AVStream *video_in = s->input->streams[s->video_stream];

  int64_t pts = src->best_effort_timestamp;
  if (pts == AV_NOPTS_VALUE) pts = src->pts;
  if (pts == AV_NOPTS_VALUE) {
    pts = av_rescale_q(
        s->encoded_frames,
        (AVRational){1, s->encoder->framerate.num ? s->encoder->framerate.num : 25},
        (AVRational){s->encoder->framerate.den ? s->encoder->framerate.den : 1, 1});
  }
  double seconds = pts * av_q2d(video_in->time_base);
  if (!(seconds >= 0) || seconds != seconds) seconds = 0;

  if (s->start_seconds > 0 && !s->video_started) {
    if (seconds < s->start_seconds - 0.001) return 0;
    s->video_started = 1;
    s->force_next_keyframe = 1;
  }

  if (src->format != s->encoded_input_format ||
      src->width != s->encoded_input_width ||
      src->height != s->encoded_input_height) {
    s->scaler = sws_getCachedContext(
        s->scaler,
        src->width,
        src->height,
        (enum AVPixelFormat)src->format,
        s->encoder->width,
        s->encoder->height,
        s->encoder->pix_fmt,
        SWS_BILINEAR,
        NULL,
        NULL,
        NULL);
    if (!s->scaler) return AVERROR(ENOMEM);
    s->encoded_input_format = src->format;
    s->encoded_input_width = src->width;
    s->encoded_input_height = src->height;
  }

  int ret = av_frame_make_writable(dst);
  if (ret < 0) return ret;
  sws_scale(
      s->scaler,
      (const uint8_t *const *)src->data,
      src->linesize,
      0,
      src->height,
      dst->data,
      dst->linesize);

  dst->pts = av_rescale_q(pts, video_in->time_base, s->encoder->time_base);
  dst->pict_type = s->force_next_keyframe ? AV_PICTURE_TYPE_I : AV_PICTURE_TYPE_NONE;
  s->force_next_keyframe = 0;
  s->encoded_frames++;

  ret = avcodec_send_frame(s->encoder, dst);
  if (ret < 0) return ret;
  ret = stream_write_encoded_packets(s);
  if (ret < 0) return ret;

  if (seconds > s->position) s->position = seconds;
  return 0;
}

static int stream_drain_decoder(Bvc2Stream *s) {
  for (;;) {
    int ret = avcodec_receive_frame(s->decoder, s->decoded);
    if (ret == AVERROR(EAGAIN) || ret == AVERROR_EOF) return 0;
    if (ret < 0) return ret;
    ret = stream_encode_decoded_frame(s);
    av_frame_unref(s->decoded);
    if (ret < 0) return ret;
  }
}

static int stream_open_output(Bvc2Stream *s) {
  AVStream *video_in = s->input->streams[s->video_stream];
  AVStream *audio_in = s->audio_stream >= 0 ? s->input->streams[s->audio_stream] : NULL;
  const AVCodec *encoder_codec = avcodec_find_encoder_by_name("libx264");
  if (!encoder_codec) return AVERROR_ENCODER_NOT_FOUND;

  s->encoder = avcodec_alloc_context3(encoder_codec);
  if (!s->encoder) return AVERROR(ENOMEM);
  s->encoder->width = video_in->codecpar->width;
  s->encoder->height = video_in->codecpar->height;
  AVRational frame_rate = av_guess_frame_rate(s->input, video_in, NULL);
  if (frame_rate.num <= 0 || frame_rate.den <= 0) frame_rate = (AVRational){25, 1};
  s->encoder->framerate = frame_rate;
  s->encoder->time_base = av_inv_q(frame_rate);
  s->encoder->thread_count = s->encoder_threads;
  s->encoder->thread_type = FF_THREAD_FRAME;
  s->encoder->pix_fmt = AV_PIX_FMT_YUV420P;
  s->encoder->gop_size = (int)(av_q2d(frame_rate) * 2.0 + 0.5);
  if (s->encoder->gop_size < 25) s->encoder->gop_size = 25;
  s->encoder->max_b_frames = 0;
  s->encoder->flags |= AV_CODEC_FLAG_GLOBAL_HEADER;
  s->encoder->color_range = s->decoder->color_range;
  s->encoder->colorspace = s->decoder->colorspace;
  s->encoder->color_primaries = s->decoder->color_primaries;
  s->encoder->color_trc = s->decoder->color_trc;

  int ret = av_opt_set(s->encoder->priv_data, "preset", preset_name(s->preset), 0);
  if (ret < 0) return ret;
  ret = av_opt_set(s->encoder->priv_data, "tune", "zerolatency", 0);
  if (ret < 0) return ret;
  ret = av_opt_set_int(s->encoder->priv_data, "crf", s->crf, 0);
  if (ret < 0) return ret;
  ret = av_opt_set(s->encoder->priv_data, "x264opts", "sliced-threads=0:lookahead-threads=1", 0);
  if (ret < 0) return ret;
  ret = avcodec_open2(s->encoder, encoder_codec, NULL);
  if (ret < 0) return ret;

  ret = avformat_alloc_output_context2(&s->output, NULL, "mp4", "stream.mp4");
  if (ret < 0) return ret;
  s->video_out = avformat_new_stream(s->output, NULL);
  if (!s->video_out) return AVERROR(ENOMEM);
  ret = avcodec_parameters_from_context(s->video_out->codecpar, s->encoder);
  if (ret < 0) return ret;
  s->video_out->time_base = s->encoder->time_base;

  if (audio_in && audio_in->codecpar->codec_id == AV_CODEC_ID_AAC) {
    s->audio_out = avformat_new_stream(s->output, NULL);
    if (!s->audio_out) return AVERROR(ENOMEM);
    ret = avcodec_parameters_copy(s->audio_out->codecpar, audio_in->codecpar);
    if (ret < 0) return ret;
    s->audio_out->codecpar->codec_tag = 0;
    s->audio_out->time_base = audio_in->time_base;
  }

  av_dict_copy(&s->output->metadata, s->input->metadata, 0);
  s->out_io_buf = (uint8_t *)av_malloc(STREAM_IO_BUF_SIZE);
  if (!s->out_io_buf) return AVERROR(ENOMEM);
  s->out_pb = avio_alloc_context(
      s->out_io_buf, STREAM_IO_BUF_SIZE, 1, s, NULL, stream_write_packet, NULL);
  if (!s->out_pb) return AVERROR(ENOMEM);
  s->output->pb = s->out_pb;
  s->output->flags |= AVFMT_FLAG_CUSTOM_IO;

  AVDictionary *mux_options = NULL;
  av_dict_set(&mux_options, "movflags", "+empty_moov+default_base_moof+frag_keyframe", 0);
  ret = avformat_write_header(s->output, &mux_options);
  av_dict_free(&mux_options);
  if (ret < 0) return ret;
  avio_flush(s->out_pb);

  s->encoded = av_frame_alloc();
  if (!s->encoded) return AVERROR(ENOMEM);
  s->encoded->format = s->encoder->pix_fmt;
  s->encoded->width = s->encoder->width;
  s->encoded->height = s->encoder->height;
  ret = av_frame_get_buffer(s->encoded, 0);
  if (ret < 0) return ret;
  return 0;
}

static int stream_attempt_open(Bvc2Stream *s) {
  stream_reset_stream_state(s);
  int ret = 0;

  s->in_io_buf = (uint8_t *)av_malloc(STREAM_IO_BUF_SIZE);
  if (!s->in_io_buf) return AVERROR(ENOMEM);
  s->in_pb = avio_alloc_context(
      s->in_io_buf, STREAM_IO_BUF_SIZE, 0, s, stream_read_packet, NULL, stream_seek_cb);
  if (!s->in_pb) return AVERROR(ENOMEM);
  s->in_pb->seekable = AVIO_SEEKABLE_NORMAL;

  s->input = avformat_alloc_context();
  if (!s->input) return AVERROR(ENOMEM);
  s->input->pb = s->in_pb;
  s->input->flags |= AVFMT_FLAG_CUSTOM_IO;

  ret = avformat_open_input(&s->input, "stream.mp4", NULL, NULL);
  if (ret == AVERROR(EAGAIN)) return STREAM_RC_NEED_INPUT;
  if (ret < 0) return log_error("stream open input", ret);
  s->input->pb = s->in_pb;

  ret = avformat_find_stream_info(s->input, NULL);
  if (ret == AVERROR(EAGAIN)) return STREAM_RC_NEED_INPUT;
  if (ret < 0) return log_error("stream info", ret);

  s->video_stream = av_find_best_stream(s->input, AVMEDIA_TYPE_VIDEO, -1, -1, NULL, 0);
  if (s->video_stream < 0) return log_error("stream video stream", s->video_stream);
  s->audio_stream = av_find_best_stream(s->input, AVMEDIA_TYPE_AUDIO, -1, -1, NULL, 0);

  AVStream *video_in = s->input->streams[s->video_stream];
  const AVCodec *decoder_codec = avcodec_find_decoder(video_in->codecpar->codec_id);
  if (!decoder_codec) return log_error("stream decoder", AVERROR_DECODER_NOT_FOUND);
  s->decoder = avcodec_alloc_context3(decoder_codec);
  if (!s->decoder) return AVERROR(ENOMEM);
  s->decoder->pkt_timebase = video_in->time_base;
  s->decoder->thread_count = s->decoder_threads;
  s->decoder->thread_type = 0;
  ret = avcodec_parameters_to_context(s->decoder, video_in->codecpar);
  if (ret < 0) return log_error("stream decoder params", ret);
  ret = avcodec_open2(s->decoder, decoder_codec, NULL);
  if (ret < 0) return log_error("stream open decoder", ret);

  if (video_in->codecpar->width <= 0 || video_in->codecpar->height <= 0) {
    return log_error("stream dimensions", AVERROR_INVALIDDATA);
  }
  s->duration = s->input->duration > 0 ? (double)s->input->duration / AV_TIME_BASE : 0;
  if (s->duration <= 0 && video_in->duration > 0) {
    s->duration = video_in->duration * av_q2d(video_in->time_base);
  }

  ret = stream_open_output(s);
  if (ret < 0) return log_error("stream open output", ret);

  s->decoded = av_frame_alloc();
  s->input_packet = av_packet_alloc();
  s->output_packet = av_packet_alloc();
  s->audio_packet = av_packet_alloc();
  if (!s->decoded || !s->input_packet || !s->output_packet || !s->audio_packet) {
    return AVERROR(ENOMEM);
  }

  if (s->start_seconds > 0 && !s->skip_from_start) {
    int64_t ts = av_rescale_q(
        (int64_t)(s->start_seconds * AV_TIME_BASE), AV_TIME_BASE_Q, video_in->time_base);
    ret = av_seek_frame(s->input, s->video_stream, ts, AVSEEK_FLAG_BACKWARD);
    if (ret < 0) return log_error("stream seek", ret);
    avcodec_flush_buffers(s->decoder);
    avcodec_flush_buffers(s->encoder);
    s->position = s->start_seconds;
    s->video_started = 0;
    s->audio_started = 0;
  } else if (s->start_seconds > 0) {
    // 直接从文件头解码并丢弃目标时间之前的帧：部分 VVC 片源关键帧不可独立解码（open GOP）时的安全回退。
    s->position = s->start_seconds;
    s->video_started = 0;
    s->audio_started = 0;
  }
  return 0;
}

EMSCRIPTEN_KEEPALIVE
int bvc2_stream_open(
    double total_size,
    int crf,
    int preset,
    int decoder_threads,
    int encoder_threads,
    double start_seconds) {
  av_log_set_level(AV_LOG_ERROR);
  Bvc2Stream *s = g_stream;
  if (!s) {
    s = (Bvc2Stream *)calloc(1, sizeof(Bvc2Stream));
    if (!s) return AVERROR(ENOMEM);
    stream_cache_init(&s->cache);
    if (!s->cache.data) {
      free(s);
      return AVERROR(ENOMEM);
    }
    g_stream = s;
    s->total_size = (int64_t)total_size;
    s->crf = stream_clamp_int(crf, 18, 35);
    s->preset = stream_clamp_int(preset, 0, 2);
    int max_threads = emscripten_num_logical_cores();
    if (max_threads < 2) max_threads = 2;
    if (max_threads > 16) max_threads = 16;
    int dec = stream_clamp_int(decoder_threads, 1, max_threads - 1);
    int enc = stream_clamp_int(encoder_threads, 1, max_threads - dec);
    s->decoder_threads = dec;
    s->encoder_threads = enc;
    s->skip_from_start = start_seconds < 0 ? 1 : 0;
    double abs_start = start_seconds < 0 ? -start_seconds : start_seconds;
    s->start_seconds = abs_start > 0 ? abs_start : 0;
    s->video_stream = -1;
    s->audio_stream = -1;
    s->encoded_input_format = -1;
    s->phase = STREAM_PHASE_OPEN;
  }
  if (s->phase == STREAM_PHASE_PUMP) return 0;
  if (s->phase == STREAM_PHASE_DONE) return STREAM_RC_DONE;
  if (s->phase != STREAM_PHASE_OPEN) return -1;

  s->need_set = 0;
  int ret = stream_attempt_open(s);
  if (ret == STREAM_RC_NEED_INPUT) {
    s->phase = STREAM_PHASE_OPEN;
    return STREAM_RC_NEED_INPUT;
  }
  if (ret < 0) {
    s->phase = STREAM_PHASE_ERROR;
    return ret;
  }
  s->phase = STREAM_PHASE_PUMP;
  return 0;
}

EMSCRIPTEN_KEEPALIVE
void bvc2_stream_provide(int ptr, int len, double start_offset) {
  Bvc2Stream *s = g_stream;
  if (!s || !s->cache.data || len <= 0) return;
  int64_t off = (int64_t)start_offset;
  int64_t end = off + len;
  if (off < 0) off = 0;
  if (end > s->total_size) end = s->total_size;
  const uint8_t *src = (const uint8_t *)(intptr_t)ptr;
  while (off < end) {
    int64_t page = off / STREAM_PAGE_SIZE;
    int64_t page_start = page * STREAM_PAGE_SIZE;
    int32_t in_page = (int32_t)(off - page_start);
    int32_t take = (int32_t)stream_min_i64(end - off, STREAM_PAGE_SIZE - in_page);
    StreamPageSlot *slot = stream_cache_alloc(&s->cache, page);
    uint8_t *dst = stream_slot_data(&s->cache, slot);
    memcpy(dst + in_page, src, take);
    if (in_page + take > slot->len) slot->len = in_page + take;
    off += take;
    src += take;
  }
}

static int stream_process_packet(Bvc2Stream *s) {
  int ret = 0;
  AVPacket *pkt = s->input_packet;
  if (pkt->stream_index == s->video_stream) {
    ret = avcodec_send_packet(s->decoder, pkt);
    if (ret == AVERROR(EAGAIN)) {
      ret = stream_drain_decoder(s);
      if (ret >= 0) ret = avcodec_send_packet(s->decoder, pkt);
    }
    if (ret < 0) return ret;
    ret = stream_drain_decoder(s);
    if (ret < 0) return ret;
  } else if (s->audio_out && pkt->stream_index == s->audio_stream) {
    AVStream *audio_in = s->input->streams[s->audio_stream];
    if (s->start_seconds > 0 && !s->audio_started) {
      int64_t pts = pkt->pts != AV_NOPTS_VALUE ? pkt->pts : pkt->dts;
      double sec = pts != AV_NOPTS_VALUE ? pts * av_q2d(audio_in->time_base) : s->start_seconds;
      if (sec < s->start_seconds - 0.02) return 0;
      s->audio_started = 1;
    }
    av_packet_ref(s->audio_packet, pkt);
    av_packet_rescale_ts(s->audio_packet, audio_in->time_base, s->audio_out->time_base);
    s->audio_packet->stream_index = s->audio_out->index;
    s->audio_packet->pos = -1;
    ret = av_interleaved_write_frame(s->output, s->audio_packet);
    av_packet_unref(s->audio_packet);
  }
  return ret;
}

EMSCRIPTEN_KEEPALIVE
int bvc2_stream_pump(int budget_ms) {
  Bvc2Stream *s = g_stream;
  if (!s) return -1;
  if (s->phase == STREAM_PHASE_DONE) return STREAM_RC_DONE;
  if (s->phase != STREAM_PHASE_PUMP) return -1;
  s->need_set = 0;
  double deadline = emscripten_get_now() + (budget_ms > 0 ? (double)budget_ms : 0.0);
  int did_work = 0;
  for (;;) {
    if (s->eof_stage == 0) {
      int64_t gate_end = stream_min_i64(s->total_size, s->in_pos + STREAM_GATE_BYTES);
      if (s->in_pos < s->total_size && !stream_cache_ready(&s->cache, s->in_pos, gate_end)) {
        s->need_set = 1;
        s->need_start = s->in_pos;
        s->need_end = gate_end;
        return STREAM_RC_NEED_INPUT;
      }
      int ret = av_read_frame(s->input, s->input_packet);
      if (ret == AVERROR(EAGAIN)) {
        if (s->need_set) return STREAM_RC_NEED_INPUT;
        return log_error("stream read frame", ret);
      }
      if (ret == AVERROR_EOF) {
        s->eof_stage = 1;
      } else if (ret < 0) {
        return log_error("stream read frame", ret);
      } else {
        ret = stream_process_packet(s);
        av_packet_unref(s->input_packet);
        if (ret < 0) return log_error("stream process", ret);
        if (s->output && s->output->pb) avio_flush(s->output->pb);
        did_work = 1;
      }
    }
    if (s->eof_stage == 1) {
      int ret = stream_drain_decoder(s);
      if (ret < 0) return log_error("stream drain decoder", ret);
      ret = avcodec_send_packet(s->decoder, NULL);
      if (ret < 0 && ret != AVERROR_EOF) return log_error("stream flush decoder", ret);
      s->eof_stage = 2;
    }
    if (s->eof_stage == 2) {
      int ret = avcodec_send_frame(s->encoder, NULL);
      if (ret < 0 && ret != AVERROR_EOF) return log_error("stream flush encoder", ret);
      ret = stream_write_encoded_packets(s);
      if (ret < 0) return log_error("stream flush packets", ret);
      s->eof_stage = 3;
    }
    if (s->eof_stage == 3) {
      int ret = av_write_trailer(s->output);
      if (ret < 0) return log_error("stream trailer", ret);
      if (s->output->pb) avio_flush(s->output->pb);
      s->eof_stage = 4;
      s->phase = STREAM_PHASE_DONE;
      if (s->duration > 0) s->position = s->duration;
      return STREAM_RC_DONE;
    }
    if (did_work && emscripten_get_now() >= deadline) break;
  }
  return STREAM_RC_CONTINUE;
}

EMSCRIPTEN_KEEPALIVE
double bvc2_stream_need_start(void) {
  return g_stream ? (double)g_stream->need_start : 0;
}

EMSCRIPTEN_KEEPALIVE
double bvc2_stream_need_end(void) {
  return g_stream ? (double)g_stream->need_end : 0;
}

EMSCRIPTEN_KEEPALIVE
int bvc2_stream_output_ptr(void) {
  if (!g_stream || !g_stream->out.data) return 0;
  return (int)(intptr_t)(g_stream->out.data + g_stream->out.off);
}

EMSCRIPTEN_KEEPALIVE
int bvc2_stream_output_len(void) {
  if (!g_stream) return 0;
  return (int)(g_stream->out.len - g_stream->out.off);
}

EMSCRIPTEN_KEEPALIVE
void bvc2_stream_output_consume(int bytes) {
  Bvc2Stream *s = g_stream;
  if (!s || bytes <= 0) return;
  size_t pending = s->out.len - s->out.off;
  if ((size_t)bytes >= pending) {
    s->out.len = 0;
    s->out.off = 0;
    return;
  }
  s->out.off += (size_t)bytes;
  if (s->out.off >= 1024 * 1024 || s->out.off * 2 >= s->out.len) {
    size_t remain = s->out.len - s->out.off;
    memmove(s->out.data, s->out.data + s->out.off, remain);
    s->out.len = remain;
    s->out.off = 0;
  }
}

EMSCRIPTEN_KEEPALIVE
double bvc2_stream_duration(void) {
  return g_stream ? g_stream->duration : 0;
}

EMSCRIPTEN_KEEPALIVE
double bvc2_stream_position(void) {
  return g_stream ? g_stream->position : 0;
}

EMSCRIPTEN_KEEPALIVE
int bvc2_stream_width(void) {
  return g_stream && g_stream->video_out ? g_stream->video_out->codecpar->width : 0;
}

EMSCRIPTEN_KEEPALIVE
int bvc2_stream_height(void) {
  return g_stream && g_stream->video_out ? g_stream->video_out->codecpar->height : 0;
}

EMSCRIPTEN_KEEPALIVE
int bvc2_stream_has_audio(void) {
  return g_stream && g_stream->audio_out ? 1 : 0;
}

EMSCRIPTEN_KEEPALIVE
void bvc2_stream_close(void) {
  Bvc2Stream *s = g_stream;
  if (!s) return;
  stream_free_attempt(s);
  stream_cache_free(&s->cache);
  if (s->out.data) av_free(s->out.data);
  free(s);
  g_stream = NULL;
}
