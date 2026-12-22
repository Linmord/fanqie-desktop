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
