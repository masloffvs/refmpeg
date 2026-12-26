/**
 * Fluent, side-effect-free ffmpeg argument builder. The worker injects `execute`,
 * so the exact command line of any node can be asserted without an ffmpeg binary.
 */

export type VideoCodec = 'h264' | 'h265' | 'vp9' | 'prores' | 'copy' | 'none';
export type AudioCodec = 'aac' | 'opus' | 'mp3' | 'flac' | 'pcm' | 'copy' | 'none';

export interface OutputOptions {
  /** `false` stream-copies: instant, but cuts land on keyframes. Default `true`. */
  reencode?: boolean;
  video?: VideoCodec;
  audio?: AudioCodec;
  /** Constant quality, lower is better. Intermediates default to a visually lossless 16. */
  crf?: number;
  /** kbit/s, instead of constant quality: for a file that has to fit a size. H.264 and H.265 only. */
  videoBitrate?: number;
  preset?: string;
  audioBitrate?: string;
  fps?: number;
}

export interface RunOptions {
  /** Slice of the node's 0–100 range this command covers; for multi-pass nodes. */
  progress?: readonly [from: number, to: number];
}

export interface FFmpegInvocation {
  args: string[];
  /** Seconds of output to expect; `null` lets the runner fall back to the input duration. */
  expectedDuration: number | null;
  inputPaths: string[];
  progress: readonly [number, number];
}

export type FFmpegExecutor = (invocation: FFmpegInvocation) => Promise<void>;

interface InputEntry {
  source: string;
  options: string[];
  isFile: boolean;
}

type ContainerDefaults = { video: VideoCodec; audio: AudioCodec; image?: boolean };

const CONTAINERS: Record<string, ContainerDefaults> = {
  '.mp4': { video: 'h264', audio: 'aac' },
  '.mov': { video: 'prores', audio: 'pcm' },
  '.webm': { video: 'vp9', audio: 'opus' },
  '.flac': { video: 'none', audio: 'flac' },
  '.m4a': { video: 'none', audio: 'aac' },
  '.wav': { video: 'none', audio: 'pcm' },
  '.mp3': { video: 'none', audio: 'mp3' },
  '.ogg': { video: 'none', audio: 'opus' },
  '.png': { video: 'none', audio: 'none', image: true },
  '.jpg': { video: 'none', audio: 'none', image: true },
  '.webp': { video: 'none', audio: 'none', image: true },
  '.gif': { video: 'none', audio: 'none', image: true },
};

/** Constant quality, or a bitrate that may peak a little above itself. */
const rate = (o: OutputOptions, crf: number): string[] =>
  o.videoBitrate === undefined
    ? ['-crf', String(o.crf ?? crf)]
    : ['-b:v', `${o.videoBitrate}k`, '-maxrate', `${Math.round(o.videoBitrate * 1.5)}k`, '-bufsize', `${o.videoBitrate * 2}k`];

function videoArgs(codec: VideoCodec, o: OutputOptions): string[] {
  switch (codec) {
    case 'none':
      return ['-vn'];
    case 'copy':
      return ['-c:v', 'copy'];
    case 'h264':
      return [
        '-c:v', 'libx264', '-preset', o.preset ?? 'veryfast', ...rate(o, 16),
        // A keyframe every second keeps scrubbing in the browser responsive.
        '-pix_fmt', 'yuv420p', '-force_key_frames', 'expr:gte(t,n_forced*1)',
      ];
    case 'h265':
      return [
        '-c:v', 'libx265', '-preset', o.preset ?? 'fast', ...rate(o, 20),
        '-pix_fmt', 'yuv420p', '-tag:v', 'hvc1', '-x265-params', 'log-level=error',
      ];
    case 'vp9':
      return [
        '-c:v', 'libvpx-vp9', '-crf', String(o.crf ?? 28), '-b:v', '0',
        '-row-mt', '1', '-deadline', 'good', '-cpu-used', '4', '-pix_fmt', 'yuv420p',
      ];
    case 'prores':
      return ['-c:v', 'prores_ks', '-profile:v', '3', '-pix_fmt', 'yuv422p10le'];
  }
}

function audioArgs(codec: AudioCodec, o: OutputOptions): string[] {
  switch (codec) {
    case 'none':
      return ['-an'];
    case 'copy':
      return ['-c:a', 'copy'];
    case 'aac':
      return ['-c:a', 'aac', '-b:a', o.audioBitrate ?? '256k'];
    case 'opus':
      return ['-c:a', 'libopus', '-b:a', o.audioBitrate ?? '160k'];
    case 'mp3':
      return ['-c:a', 'libmp3lame', '-b:a', o.audioBitrate ?? '192k'];
    case 'flac':
      return ['-c:a', 'flac'];
    case 'pcm':
      return ['-c:a', 'pcm_s16le'];
  }
}

const seconds = (value: number) => String(Number(value.toFixed(6)));

export class FFmpegCommand {
  readonly #execute: FFmpegExecutor;
  readonly #inputs: InputEntry[] = [];
  readonly #videoFilters: string[] = [];
  readonly #audioFilters: string[] = [];
  readonly #complex: string[] = [];
  readonly #maps: string[] = [];
  readonly #extra: string[] = [];
  #duration: number | null = null;
  #expected: number | null = null;
  #output: { path: string; options: OutputOptions } | null = null;

  constructor(execute: FFmpegExecutor) {
    this.#execute = execute;
  }

  input(path: string, ...options: string[]): this {
    this.#inputs.push({ source: path, options: [...options], isFile: true });
    return this;
  }

  /** Synthetic source, e.g. `anullsrc=r=48000:cl=stereo`. */
  generate(filter: string): this {
    this.#inputs.push({ source: filter, options: ['-f', 'lavfi'], isFile: false });
    return this;
  }

  /** Seeks the most recently added input. Accurate when the output is re-encoded. */
  setStartTime(time: number): this {
    const last = this.#inputs.at(-1);
    if (!last) throw new Error('setStartTime() needs an input() first');
    if (time > 0) last.options.push('-ss', seconds(time));
    return this;
  }

  /** Limits the length of the output. */
  setDuration(duration: number): this {
    if (!(duration > 0)) throw new Error('Длительность должна быть больше нуля');
    this.#duration = duration;
    return this;
  }

  videoFilter(...filters: string[]): this {
    this.#videoFilters.push(...filters);
    return this;
  }

  audioFilter(...filters: string[]): this {
    this.#audioFilters.push(...filters);
    return this;
  }

  /** Filtergraph chains; reference results through `map('[label]')`. */
  complexFilter(...chains: string[]): this {
    this.#complex.push(...chains);
    return this;
  }

  map(...specifiers: string[]): this {
    this.#maps.push(...specifiers);
    return this;
  }

  outputOptions(...args: string[]): this {
    this.#extra.push(...args);
    return this;
  }

  /** Tells the progress bar how long the result is when ffmpeg's inputs do not reveal it. */
  expectDuration(duration: number | null): this {
    this.#expected = duration;
    return this;
  }

  output(path: string, options: OutputOptions = {}): this {
    this.#output = { path, options };
    return this;
  }

  build(): FFmpegInvocation {
    if (!this.#output) throw new Error('output() is required');
    if (this.#inputs.length === 0) throw new Error('input() is required');
    const { path, options } = this.#output;
    const extension = path.slice(path.lastIndexOf('.')).toLowerCase();
    const container = CONTAINERS[extension];
    if (!container) throw new Error(`Unsupported output container "${extension}"`);

    const args: string[] = [];
    for (const { options: inputOptions, source } of this.#inputs) {
      args.push(...inputOptions, '-i', source);
    }
    if (this.#complex.length > 0) args.push('-filter_complex', this.#complex.join(';'));
    for (const specifier of this.#maps) args.push('-map', specifier);
    if (this.#videoFilters.length > 0) args.push('-vf', this.#videoFilters.join(','));
    if (this.#audioFilters.length > 0) args.push('-af', this.#audioFilters.join(','));

    if (container.image) {
      if (extension === '.jpg') args.push('-q:v', '3');
    } else if (options.reencode === false) {
      args.push('-c', 'copy', '-avoid_negative_ts', 'make_zero');
    } else {
      args.push(...videoArgs(options.video ?? container.video, options));
      args.push(...audioArgs(options.audio ?? container.audio, options));
    }
    if (options.fps !== undefined) args.push('-r', String(options.fps));
    if (this.#duration !== null) args.push('-t', seconds(this.#duration));
    if (extension === '.mp4' || extension === '.mov' || extension === '.m4a') {
      args.push('-movflags', '+faststart');
    }
    args.push(...this.#extra, path);

    return {
      args,
      expectedDuration: this.#expected ?? this.#duration,
      inputPaths: this.#inputs.filter((i) => i.isFile).map((i) => i.source),
      progress: [0, 100],
    };
  }

  async run({ progress = [0, 100] }: RunOptions = {}): Promise<void> {
    await this.#execute({ ...this.build(), progress });
  }
}

/** `#RRGGBB` → the `0xRRGGBB` form filters understand. */
export const ffColor = (hex: string) => `0x${hex.slice(1)}`;
