import { describe, expect, test } from 'bun:test';
import { FFmpegCommand } from '@remppeg/node-sdk/ffmpeg';
import { buildCommandLine, parseProbe, parseProgress } from '../src/ffmpeg-runner.ts';
import { onGpu } from '../src/gpu.ts';
import { isBrowserPlayable } from '../src/playable.ts';

test('parseProgress reads both spellings as microseconds', () => {
  expect(parseProgress('out_time_us=1500000')).toBe(1.5);
  expect(parseProgress('out_time_ms=1500000\r')).toBe(1.5);
  expect(parseProgress('out_time_ms=N/A')).toBeNull();
  expect(parseProgress('out_time=00:00:01.500000')).toBeNull();
  expect(parseProgress('progress=continue')).toBeNull();
});

test('buildCommandLine keeps the output last', () => {
  const line = buildCommandLine(['-i', 'in.mp4', 'out.mp4']);
  expect(line[0]).toBe('ffmpeg');
  expect(line.slice(line.indexOf('-progress'), line.indexOf('-progress') + 2)).toEqual(['-progress', 'pipe:1']);
  expect(line.at(-1)).toBe('out.mp4');
});

describe('parseProbe', () => {
  test('swaps the sides of a phone clip that is stored rotated', () => {
    const info = parseProbe({
      streams: [
        {
          codec_type: 'video', codec_name: 'h264', width: 1920, height: 1080,
          avg_frame_rate: '30000/1001', side_data_list: [{ rotation: -90 }],
        },
        { codec_type: 'audio', codec_name: 'aac', sample_rate: '48000' },
      ],
      format: { format_name: 'mov,mp4', duration: '3.5', size: '1000' },
    });
    expect(info).toMatchObject({ width: 1080, height: 1920, fps: 29.97, hasAudio: true, duration: 3.5 });
  });
  test('does not take cover art for a video', () => {
    const info = parseProbe({
      streams: [
        { codec_type: 'audio', codec_name: 'mp3' },
        { codec_type: 'video', codec_name: 'mjpeg', width: 500, height: 500, disposition: { attached_pic: 1 } },
      ],
      format: { format_name: 'mp3', duration: '60' },
    });
    expect(info).toMatchObject({ hasVideo: false, hasAudio: true, width: null });
  });
});

test('only files that every browser plays go without a proxy', () => {
  const info = parseProbe({
    streams: [{ codec_type: 'video', codec_name: 'h264', pix_fmt: 'yuv420p' }],
    format: { format_name: 'mov' },
  });
  expect(isBrowserPlayable('video', '.mp4', info)).toBe(true);
  expect(isBrowserPlayable('video', '.mkv', info)).toBe(false);
  expect(isBrowserPlayable('video', '.mp4', { ...info, videoCodec: 'hevc' })).toBe(false);
  expect(isBrowserPlayable('video', '.mp4', { ...info, pixelFormat: 'yuv422p10le' })).toBe(false);
  expect(isBrowserPlayable('video', '.mp4', { ...info, audioCodec: 'ac3' })).toBe(false);
});

describe('onGpu', () => {
  const both = new Set(['h264_nvenc', 'hevc_nvenc']);
  const build = (path: string, options = {}) => new FFmpegCommand(async () => {}).input('in.mp4').output(path, options).build().args;
  test('swaps the encoder and translates the quality', () => {
    const args = onGpu(build('out.mp4', { video: 'h265', crf: 25, preset: 'medium' }), both)!.join(' ');
    expect(args).toContain('-c:v hevc_nvenc');
    expect(args).toContain('-cq 28');
    expect(args).toContain('-tag:v hvc1');
    expect(args).not.toMatch(/libx265|-crf|medium|x265-params/);
    expect(args.endsWith(' out.mp4')).toBe(true);
  });
  test('leaves alone what the card cannot do', () => {
    expect(onGpu(build('out.webm'), both)).toBeNull();
    expect(onGpu(build('out.mov'), both)).toBeNull();
    expect(onGpu(build('out.mp4', { reencode: false }), both)).toBeNull();
    expect(onGpu(build('out.mp4'), new Set())).toBeNull();
  });
});
