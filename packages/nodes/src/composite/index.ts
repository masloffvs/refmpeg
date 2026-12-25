import { defineNode, ffColor, Param, Port, type MediaFile } from '@remppeg/node-sdk';
import { EVEN, fitFilter } from '../filters.ts';

/** Stills have to be looped to last as long as the video they are combined with. */
const layerOptions = (layer: MediaFile) => (layer.kind === 'image' ? ['-loop', '1'] : []);

const ANCHORS = {
  'top-left': ['M', 'M'],
  top: ['(W-w)/2', 'M'],
  'top-right': ['W-w-M', 'M'],
  center: ['(W-w)/2', '(H-h)/2'],
  'bottom-left': ['M', 'H-h-M'],
  bottom: ['(W-w)/2', 'H-h-M'],
  'bottom-right': ['W-w-M', 'H-h-M'],
} as const;

export const OverlayNode = defineNode({
  id: 'composite.overlay',
  meta: {
    title: 'Overlay',
    category: 'composite',
    icon: 'material-symbols:picture-in-picture-alt-outline-rounded',
    description: 'Картинка в картинке, логотип или водяной знак поверх видео',
  },
  inputs: {
    base: Port.video({ label: 'Base' }),
    layer: Port.video({ label: 'Layer', accepts: ['image'] }),
  },
  outputs: { video: Port.video({ label: 'Composite' }) },
  params: {
    anchor: Param.select({
      label: 'Position',
      default: 'bottom-right',
      options: [
        { value: 'top-left', label: 'Top left' },
        { value: 'top', label: 'Top' },
        { value: 'top-right', label: 'Top right' },
        { value: 'center', label: 'Center' },
        { value: 'bottom-left', label: 'Bottom left' },
        { value: 'bottom', label: 'Bottom' },
        { value: 'bottom-right', label: 'Bottom right' },
      ],
    }),
    scale: Param.number({
      label: 'Width', default: 30, min: 1, max: 100, step: 1, unit: '%', connectable: true,
    }),
    margin: Param.number({ label: 'Margin', default: 4, min: 0, max: 25, step: 0.5, unit: '%' }),
    opacity: Param.number({ label: 'Opacity', default: 100, min: 0, max: 100, step: 1, unit: '%' }),
  },
  async processing({ inputs, params, ctx }) {
    const width = inputs.base.info.width ?? 1920;
    const layerWidth = Math.max(2, Math.round((width * params.scale) / 100));
    const margin = String(Math.round((width * params.margin) / 100));
    const [x, y] = ANCHORS[params.anchor].map((expression) => expression.replace('M', margin));
    const outPath = ctx.tempFile('.mp4');
    const command = ctx
      .ffmpeg()
      .input(inputs.base.path)
      .input(inputs.layer.path, ...layerOptions(inputs.layer))
      .complexFilter(
        `[1:v]scale=${layerWidth}:-1,format=yuva420p,colorchannelmixer=aa=${params.opacity / 100}[layer]`,
        `[0:v][layer]overlay=x=${x}:y=${y}:eof_action=pass,${EVEN}[v]`,
      )
      .map('[v]', '0:a?')
      .output(outPath);
    if (inputs.base.info.duration) command.setDuration(inputs.base.info.duration);
    await command.run();
    return { video: outPath };
  },
});

export const ChromaKeyNode = defineNode({
  id: 'composite.chromakey',
  meta: {
    title: 'Chroma Key',
    category: 'composite',
    icon: 'material-symbols:person-remove-outline-rounded',
    description: 'Убирает фон заданного цвета и подставляет видео или картинку',
  },
  inputs: {
    foreground: Port.video({ label: 'Foreground' }),
    background: Port.image({ label: 'Background', accepts: ['video'] }),
  },
  outputs: { video: Port.video({ label: 'Composite' }) },
  params: {
    color: Param.color({ label: 'Key color', default: '#00B140' }),
    similarity: Param.number({ label: 'Similarity', default: 0.15, min: 0.01, max: 0.6, step: 0.01 }),
    blend: Param.number({ label: 'Edge blend', default: 0.05, min: 0, max: 0.5, step: 0.01 }),
  },
  async processing({ inputs, params, ctx }) {
    const { width, height, duration } = inputs.foreground.info;
    const outPath = ctx.tempFile('.mp4');
    const command = ctx
      .ffmpeg()
      .input(inputs.foreground.path)
      .input(inputs.background.path, ...layerOptions(inputs.background))
      .complexFilter(
        `[0:v]chromakey=${ffColor(params.color)}:${params.similarity}:${params.blend}[key]`,
        `[1:v]${fitFilter(width ?? 1920, height ?? 1080, 'cover')}[bg]`,
        `[bg][key]overlay=eof_action=pass,${EVEN}[v]`,
      )
      .map('[v]', '0:a?')
      .output(outPath);
    if (duration) command.setDuration(duration);
    await command.run();
    return { video: outPath };
  },
});

const TEXT_Y = { top: 'h*0.08', center: '(h-text_h)/2', bottom: 'h*0.92-text_h' };

export const TextNode = defineNode({
  id: 'composite.text',
  meta: {
    title: 'Text',
    category: 'composite',
    icon: 'material-symbols:title-rounded',
    description: 'Титры и подписи поверх видео',
  },
  inputs: { video: Port.video({ label: 'Source' }) },
  outputs: { video: Port.video({ label: 'Titled' }) },
  params: {
    text: Param.text({
      label: 'Text', default: 'Заголовок', multiline: true, maxLength: 500, connectable: true,
    }),
    font: Param.select({
      label: 'Font',
      default: 'Inter',
      options: [
        { value: 'Inter', label: 'Inter' },
        { value: 'Roboto', label: 'Roboto' },
        { value: 'DejaVu Sans Mono', label: 'DejaVu Mono' },
      ],
    }),
    size: Param.number({
      label: 'Size', default: 8, min: 1, max: 40, step: 0.5, unit: '%',
      description: 'Высота шрифта в процентах от высоты кадра',
    }),
    color: Param.color({ label: 'Color', default: '#FFFFFF' }),
    position: Param.select({
      label: 'Position',
      default: 'bottom',
      options: [
        { value: 'top', label: 'Top' },
        { value: 'center', label: 'Center' },
        { value: 'bottom', label: 'Bottom' },
      ],
    }),
    box: Param.boolean({ label: 'Backdrop', default: true }),
    start: Param.timecode({ label: 'Show from', default: 0 }),
    end: Param.timecode({ label: 'Show until', default: 0, description: '0 — до конца клипа' }),
  },
  validate: ({ start, end }) =>
    end !== 0 && end <= start ? 'Show until должен быть позже Show from' : null,
  async processing({ inputs, params, ctx }) {
    if (params.text.trim() === '') return { video: inputs.video.path };
    // A textfile keeps user text out of the filtergraph syntax entirely.
    const textFile = await ctx.writeText('.txt', params.text);
    const fontSize = Math.max(4, Math.round(((inputs.video.info.height ?? 1080) * params.size) / 100));
    const until = params.end === 0 ? 1e6 : params.end;
    const outPath = ctx.tempFile('.mp4');
    await ctx
      .ffmpeg()
      .input(inputs.video.path)
      .videoFilter(
        [
          `drawtext=textfile=${textFile}`,
          'expansion=none',
          `font='${params.font}'`,
          `fontsize=${fontSize}`,
          `fontcolor=${ffColor(params.color)}`,
          'text_align=C',
          'x=(w-text_w)/2',
          `y=${TEXT_Y[params.position]}`,
          `line_spacing=${Math.round(fontSize * 0.2)}`,
          ...(params.box
            ? ['box=1', 'boxcolor=0x000000@0.55', `boxborderw=${Math.round(fontSize * 0.35)}`]
            : []),
          `enable='between(t,${params.start},${until})'`,
        ].join(':'),
        EVEN,
      )
      .output(outPath)
      .run();
    return { video: outPath };
  },
});
