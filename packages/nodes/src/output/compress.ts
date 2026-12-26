import { defineNode, NodeError, Param, Port } from '@remppeg/node-sdk';
import { EVEN } from '../filters.ts';

/** Sizes of the short side to step down through when the bitrate cannot carry the picture. */
const SIDES = [1080, 720, 480, 360] as const;
/** Bits for each pixel of each frame below which H.264 falls apart into blocks. */
const ENOUGH = 0.06;

/** The short side to shrink to: the largest that `kbps` can still fill, never above the source. */
export function sideFor(kbps: number, width: number, height: number, fps: number): number {
  const short = Math.min(width, height);
  const fits = (side: number) => (kbps * 1000) / (width * height * (side / short) ** 2 * fps) >= ENOUGH;
  return [short, ...SIDES.filter((side) => side < short)].find(fits) ?? Math.min(short, SIDES.at(-1)!);
}

/** How the room is shared between sound and picture, in kbit/s. */
export function budget(megabytes: number, seconds: number, sound: boolean): { video: number; audio: number } {
  // A little is left for the container and for the encoder to miss by.
  const total = (megabytes * 8000 * 0.95) / seconds;
  const audio = !sound ? 0 : total > 600 ? 128 : total > 250 ? 64 : 32;
  return { video: Math.floor(total - audio), audio };
}

const shrink = (side: number) =>
  `scale='if(gt(iw,ih),-2,min(iw,${side}))':'if(gt(iw,ih),min(ih,${side}),-2)':flags=lanczos`;

const CRF = { high: 22, medium: 26, small: 31 } as const;

export const CompressVideoNode = defineNode({
  id: 'output.compress-video',
  meta: {
    title: 'Compress Video',
    category: 'output',
    icon: 'material-symbols:compress-rounded',
    description: 'Уменьшает видео: уложить в заданный размер или сжать с выбранным качеством',
  },
  inputs: { video: Port.video({ label: 'Video' }) },
  outputs: { video: Port.video({ label: 'Compressed' }) },
  params: {
    mode: Param.select({
      label: 'Mode',
      default: 'size',
      options: [
        { value: 'size', label: 'Fit into a size' },
        { value: 'quality', label: 'By quality' },
      ],
    }),
    size: Param.number({ label: 'Size, MB', default: 25, min: 1, max: 4000, slider: false, connectable: true }),
    quality: Param.select({
      label: 'Quality (by quality)',
      default: 'medium',
      options: [
        { value: 'high', label: 'High' },
        { value: 'medium', label: 'Medium' },
        { value: 'small', label: 'Small' },
      ],
    }),
    resolution: Param.select({
      label: 'Resolution',
      default: 'auto',
      options: [
        { value: 'auto', label: 'Auto' },
        { value: 'source', label: 'As source' },
        { value: '1080', label: '1080p' },
        { value: '720', label: '720p' },
        { value: '480', label: '480p' },
      ],
    }),
    fps: Param.select({
      label: 'Frame rate',
      default: 'source',
      options: [
        { value: 'source', label: 'As source' },
        { value: '30', label: '30' },
        { value: '24', label: '24' },
      ],
    }),
    codec: Param.select({
      label: 'Codec',
      default: 'h264',
      options: [
        { value: 'h264', label: 'H.264, plays everywhere' },
        { value: 'h265', label: 'H.265, smaller' },
      ],
    }),
  },
  async processing({ inputs, params, ctx }) {
    const { path, info } = inputs.video;
    const limit = params.size * 1_000_000;
    const bySize = params.mode === 'size';
    const untouched = params.fps === 'source' && (params.resolution === 'auto' || params.resolution === 'source');
    // A file that already fits would only lose quality, or even grow.
    if (bySize && untouched && info.size <= limit && info.videoCodec === params.codec && /mp4/.test(info.format)) {
      return { video: path };
    }
    if (!info.duration) throw new NodeError('Не удалось узнать длительность видео');
    const fps = params.fps === 'source' ? (info.fps ?? 30) : Number(params.fps);
    let { video, audio } = bySize ? budget(params.size, info.duration, info.hasAudio) : { video: 0, audio: 128 };
    if (bySize) {
      if (video < 40) {
        const least = Math.ceil(((40 + audio) * info.duration) / (8000 * 0.95));
        throw new NodeError(`${params.size} МБ на такую длину не хватит: нужно хотя бы ${least} МБ`);
      }
      // More bits than the source has would not bring anything back.
      if (info.bitrate) video = Math.min(video, Math.round(info.bitrate / 1000));
    }
    const side =
      params.resolution === 'source' ? null
      : params.resolution !== 'auto' ? Number(params.resolution)
      : bySize ? sideFor(video, info.width ?? 1280, info.height ?? 720, fps)
      : null;

    for (let attempt = 0; ; attempt++) {
      const outPath = ctx.tempFile('.mp4');
      await ctx
        .ffmpeg()
        .input(path)
        .videoFilter(...(side === null ? [] : [shrink(side)]), EVEN)
        .output(outPath, {
          video: params.codec,
          audio: 'aac',
          preset: 'medium',
          audioBitrate: `${audio || 128}k`,
          ...(bySize ? { videoBitrate: video } : { crf: CRF[params.quality] + (params.codec === 'h265' ? 3 : 0) }),
          ...(params.fps === 'source' ? {} : { fps: Number(params.fps) }),
        })
        .run();
      if (!bySize) return { video: outPath };
      const { size } = await ctx.ffprobe(outPath);
      if (size <= limit) return { video: outPath };
      if (attempt === 2) throw new NodeError(`Не получилось уложиться в ${params.size} МБ: вышло ${(size / 1e6).toFixed(1)} МБ`);
      // The encoder overshot: ask for as much less as it gave too much, and a bit more.
      video = Math.floor(video * (limit / size) * 0.93);
    }
  },
});

export const CompressImageNode = defineNode({
  id: 'output.compress-image',
  meta: {
    title: 'Compress Image',
    category: 'output',
    icon: 'material-symbols:photo-size-select-small-rounded',
    description: 'Уменьшает картинку: JPEG или WebP с выбранным качеством и размером',
  },
  inputs: { image: Port.image({ label: 'Image' }) },
  outputs: { image: Port.image({ label: 'Compressed' }) },
  params: {
    format: Param.select({
      label: 'Format',
      default: 'jpg',
      options: [
        { value: 'jpg', label: 'JPEG' },
        { value: 'webp', label: 'WebP, keeps transparency' },
      ],
    }),
    quality: Param.number({ label: 'Quality', default: 75, min: 1, max: 100, integer: true, connectable: true }),
    side: Param.optionalNumber({ label: 'Longest side, px (empty = as source)', min: 16, max: 8000, integer: true }),
  },
  async processing({ inputs, params, ctx }) {
    const outPath = ctx.tempFile(`.${params.format}`);
    const fit =
      params.side === null
        ? 'null'
        : `scale='min(iw,${params.side})':'min(ih,${params.side})':force_original_aspect_ratio=decrease:flags=lanczos`;
    const command = ctx.ffmpeg().input(inputs.image.path);
    if (params.format === 'jpg') {
      // JPEG has no transparency: what shows through is laid on white, not left to turn black.
      command.complexFilter(
        `[0:v]${fit},format=rgba,split[picture][sheet]`,
        '[sheet]format=rgb24,drawbox=color=white:t=fill[white]',
        '[white][picture]overlay=format=auto,format=yuvj420p[out]',
      );
      command.map('[out]').output(outPath).outputOptions('-q:v', String(Math.round(31 - params.quality * 0.29)));
    } else {
      command.videoFilter(fit).output(outPath).outputOptions('-quality', String(params.quality));
    }
    await command.run();
    return { image: outPath };
  },
});

export const CompressAudioNode = defineNode({
  id: 'output.compress-audio',
  meta: {
    title: 'Compress Audio',
    category: 'output',
    icon: 'material-symbols:audio-file-outline-rounded',
    description: 'Сжимает звук в MP3, AAC или Opus с выбранным битрейтом',
  },
  inputs: { audio: Port.audio({ label: 'Audio' }) },
  outputs: { audio: Port.audio({ label: 'Compressed' }) },
  params: {
    format: Param.select({
      label: 'Format',
      default: 'mp3',
      options: [
        { value: 'mp3', label: 'MP3' },
        { value: 'm4a', label: 'M4A · AAC' },
        { value: 'ogg', label: 'OGG · Opus' },
      ],
    }),
    bitrate: Param.select({
      label: 'Bitrate',
      default: '128',
      options: ['320', '192', '128', '96', '64', '32'].map((value) => ({ value, label: `${value} kbit/s` })),
    }),
    mono: Param.boolean({ label: 'Mono', default: false }),
  },
  async processing({ inputs, params, ctx }) {
    const outPath = ctx.tempFile(`.${params.format}`);
    const command = ctx
      .ffmpeg()
      .input(inputs.audio.path)
      .map('0:a:0')
      .output(outPath, { audioBitrate: `${params.bitrate}k` });
    if (params.mono) command.outputOptions('-ac', '1');
    await command.run();
    return { audio: outPath };
  },
});
