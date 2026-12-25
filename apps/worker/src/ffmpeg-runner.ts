import { NodeError, type MediaInfo } from '@remppeg/node-sdk';
import type { FFmpegInvocation } from '@remppeg/node-sdk/ffmpeg';
import { onGpu } from './gpu.ts';

const THREADS = process.env.FFMPEG_THREADS ?? '0';

/** Yields complete lines from a byte stream. */
async function* lines(stream: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let buffer = '';
  for await (const chunk of stream) {
    buffer += decoder.decode(chunk, { stream: true });
    const parts = buffer.split(/\r?\n/);
    buffer = parts.pop()!;
    yield* parts;
  }
  if (buffer) yield buffer;
}

/**
 * One line of `-progress` output → seconds of media written so far.
 * Despite its name `out_time_ms` is in microseconds, exactly like `out_time_us`.
 */
export function parseProgress(line: string): number | null {
  const match = /^out_time_(?:us|ms)=(\d+)$/.exec(line.trim());
  return match ? Number(match[1]) / 1_000_000 : null;
}

export const buildCommandLine = (args: string[]) => {
  const output = args.at(-1)!;
  return [
    'ffmpeg', '-hide_banner', '-nostdin', '-y', '-loglevel', 'error',
    '-progress', 'pipe:1', '-nostats',
    ...args.slice(0, -1),
    // Bit-exact muxing and a fixed thread count make equal inputs give equal bytes.
    '-fflags', '+bitexact', '-threads', THREADS,
    output,
  ];
};

interface RunnerOptions {
  signal: AbortSignal;
  durationOf(path: string): number | null;
  onProgress(percent: number): void;
}

export async function runFFmpeg(invocation: FFmpegInvocation, options: RunnerOptions): Promise<void> {
  const accelerated = onGpu(invocation.args);
  if (accelerated) {
    const errors = await attempt({ ...invocation, args: accelerated }, options);
    if (!errors) return;
    // The card may be out of memory or refuse the frame size; the processor takes anything.
    console.warn(`GPU encoding failed, using the CPU: ${errors.join(' | ')}`);
  }
  const errors = await attempt(invocation, options);
  if (errors) throw new NodeError(`FFmpeg завершился с ошибкой\n${errors.join('\n')}`);
}

/** Runs one command; returns the end of its error output if it failed. */
async function attempt(invocation: FFmpegInvocation, options: RunnerOptions): Promise<string[] | null> {
  options.signal.throwIfAborted();
  const process = Bun.spawn(buildCommandLine(invocation.args), {
    stdout: 'pipe',
    stderr: 'pipe',
    signal: options.signal,
    killSignal: 'SIGKILL',
  });

  const longestInput = Math.max(0, ...invocation.inputPaths.map((p) => options.durationOf(p) ?? 0));
  const total = invocation.expectedDuration ?? longestInput;
  const [from, to] = invocation.progress;
  const readProgress = async () => {
    for await (const line of lines(process.stdout)) {
      const time = parseProgress(line);
      if (time === null || total <= 0) continue;
      options.onProgress(from + Math.min(1, time / total) * (to - from));
    }
  };
  const errors: string[] = [];
  const readErrors = async () => {
    for await (const line of lines(process.stderr)) {
      if (line.trim()) errors.push(line);
      if (errors.length > 40) errors.shift();
    }
  };
  const [code] = await Promise.all([process.exited, readProgress(), readErrors()]);
  options.signal.throwIfAborted();
  if (code !== 0) return [`код ${code}`, ...errors.slice(-6)];
  options.onProgress(to);
  return null;
}

interface ProbeStream {
  codec_type: string;
  codec_name?: string;
  width?: number;
  height?: number;
  pix_fmt?: string;
  avg_frame_rate?: string;
  r_frame_rate?: string;
  sample_rate?: string;
  duration?: string;
  disposition?: { attached_pic?: number };
  side_data_list?: { rotation?: number }[];
}
interface ProbeOutput {
  streams?: ProbeStream[];
  format?: { format_name?: string; duration?: string; size?: string; bit_rate?: string };
}

const ratio = (value: string | undefined): number | null => {
  const [a, b] = (value ?? '').split('/').map(Number);
  return a && b ? Math.round((a / b) * 1000) / 1000 : null;
};
const numeric = (value: string | undefined): number | null => {
  const parsed = Number(value);
  return value !== undefined && Number.isFinite(parsed) ? parsed : null;
};

export function parseProbe(output: ProbeOutput): MediaInfo {
  const streams = output.streams ?? [];
  // Cover art in an mp3 is a video stream too, but nobody means it by "video".
  const video = streams.find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic);
  const audio = streams.find((s) => s.codec_type === 'audio');
  const rotation = video?.side_data_list?.find((d) => d.rotation !== undefined)?.rotation ?? 0;
  const sideways = Math.abs(rotation) % 180 === 90;
  return {
    duration: numeric(output.format?.duration) ?? numeric(video?.duration ?? audio?.duration),
    width: (sideways ? video?.height : video?.width) ?? null,
    height: (sideways ? video?.width : video?.height) ?? null,
    fps: ratio(video?.avg_frame_rate) ?? ratio(video?.r_frame_rate),
    hasVideo: video !== undefined,
    hasAudio: audio !== undefined,
    videoCodec: video?.codec_name ?? null,
    audioCodec: audio?.codec_name ?? null,
    pixelFormat: video?.pix_fmt ?? null,
    sampleRate: numeric(audio?.sample_rate),
    bitrate: numeric(output.format?.bit_rate),
    format: output.format?.format_name ?? 'unknown',
    size: numeric(output.format?.size) ?? 0,
  };
}

/**
 * Playlists and scripts (hls, concat, dash…) can point ffmpeg at other files or hosts,
 * so uploads are only ever opened with demuxers that read nothing but the file itself.
 */
export const SAFE_FORMATS = [
  'mov', 'mp4', 'm4a', '3gp', '3g2', 'mj2', 'matroska', 'webm', 'avi', 'flv', 'mpeg', 'mpegts',
  'asf', 'ogg', 'gif', 'mp3', 'wav', 'flac', 'aac', 'aiff', 'amr', 'caf', 'mxf', 'w64',
  'png_pipe', 'jpeg_pipe', 'webp_pipe', 'bmp_pipe', 'tiff_pipe', 'image2',
].join(',');

export async function probe(
  path: string,
  options: { signal: AbortSignal; untrusted?: boolean },
): Promise<MediaInfo> {
  const process = Bun.spawn(
    [
      'ffprobe', '-v', 'error', '-of', 'json', '-show_format', '-show_streams',
      '-protocol_whitelist', 'file',
      ...(options.untrusted ? ['-format_whitelist', SAFE_FORMATS] : []),
      path,
    ],
    { stdout: 'pipe', stderr: 'pipe', signal: options.signal, killSignal: 'SIGKILL' },
  );
  const [code, stdout, stderr] = await Promise.all([
    process.exited,
    new Response(process.stdout).text(),
    new Response(process.stderr).text(),
  ]);
  options.signal.throwIfAborted();
  if (code !== 0) throw new NodeError(`Не удалось прочитать файл: ${stderr.trim().slice(-300)}`);
  return parseProbe(JSON.parse(stdout) as ProbeOutput);
}
