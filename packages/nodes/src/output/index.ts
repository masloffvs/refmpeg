import { defineNode, Param, Port, type OutputOptions } from '@remppeg/node-sdk';
import { EVEN } from '../filters.ts';

const FORMATS = {
  'mp4-h264': { extension: '.mp4', video: 'h264', audio: 'aac' },
  'mp4-h265': { extension: '.mp4', video: 'h265', audio: 'aac' },
  'webm-vp9': { extension: '.webm', video: 'vp9', audio: 'opus' },
  'mov-prores': { extension: '.mov', video: 'prores', audio: 'pcm' },
} as const satisfies Record<string, OutputOptions & { extension: string }>;

/** CRF scales differ per encoder, so quality is picked by name rather than by number. */
const QUALITY = {
  high: { h264: 17, h265: 20, vp9: 24 },
  medium: { h264: 21, h265: 25, vp9: 31 },
  small: { h264: 27, h265: 30, vp9: 38 },
} as const;

export const ExportNode = defineNode({
  id: 'output.export',
  meta: {
    title: 'Export',
    category: 'output',
    icon: 'material-symbols:save-outline-rounded',
    description: 'Финальный рендер в выбранном формате, готовый к скачиванию',
  },
  inputs: { video: Port.video({ label: 'Video' }) },
  outputs: { video: Port.video({ label: 'File' }) },
  params: {
    format: Param.select({
      label: 'Format',
      default: 'mp4-h264',
      options: [
        { value: 'mp4-h264', label: 'MP4 · H.264' },
        { value: 'mp4-h265', label: 'MP4 · H.265' },
        { value: 'webm-vp9', label: 'WebM · VP9' },
        { value: 'mov-prores', label: 'MOV · ProRes 422 HQ' },
      ],
    }),
    quality: Param.select({
      label: 'Quality',
      default: 'high',
      options: [
        { value: 'high', label: 'High' },
        { value: 'medium', label: 'Medium' },
        { value: 'small', label: 'Small' },
      ],
    }),
    fps: Param.select({
      label: 'Frame rate',
      default: 'source',
      options: [
        { value: 'source', label: 'As source' },
        { value: '24', label: '24' },
        { value: '25', label: '25' },
        { value: '30', label: '30' },
        { value: '60', label: '60' },
      ],
    }),
  },
  async processing({ inputs, params, ctx }) {
    const { extension, video, audio } = FORMATS[params.format];
    const outPath = ctx.tempFile(extension);
    await ctx
      .ffmpeg()
      .input(inputs.video.path)
      .videoFilter(EVEN)
      .output(outPath, {
        video,
        audio,
        preset: 'medium',
        ...(video === 'prores' ? {} : { crf: QUALITY[params.quality][video] }),
        ...(params.fps === 'source' ? {} : { fps: Number(params.fps) }),
      })
      .run();
    return { video: outPath };
  },
});

export const GifNode = defineNode({
  id: 'output.gif',
  meta: {
    title: 'Export GIF',
    category: 'output',
    icon: 'material-symbols:gif-box-outline-rounded',
    description: 'Анимированный GIF с палитрой, подобранной под клип',
  },
  inputs: { video: Port.video({ label: 'Video' }) },
  outputs: { image: Port.image({ label: 'GIF' }) },
  params: {
    width: Param.number({
      label: 'Width', default: 480, min: 64, max: 1280, step: 2, integer: true, unit: 'px',
    }),
    fps: Param.number({ label: 'FPS', default: 12, min: 2, max: 30, integer: true }),
  },
  async processing({ inputs, params, ctx }) {
    const outPath = ctx.tempFile('.gif');
    await ctx
      .ffmpeg()
      .input(inputs.video.path)
      .complexFilter(
        `[0:v]fps=${params.fps},scale=${params.width}:-2:flags=lanczos,split[a][b]`,
        '[a]palettegen=stats_mode=diff[p]',
        '[b][p]paletteuse=dither=bayer:bayer_scale=4[v]',
      )
      .map('[v]')
      .output(outPath)
      .run();
    return { image: outPath };
  },
});
