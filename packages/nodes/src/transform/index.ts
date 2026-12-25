import { defineNode, ffColor, NodeError, Param, Port } from '@remppeg/node-sdk';
import { EVEN, fitFilter } from '../filters.ts';

export const ResizeNode = defineNode({
  id: 'video.resize',
  meta: {
    title: 'Resize',
    category: 'transform',
    icon: 'material-symbols:aspect-ratio-rounded',
    description: 'Новый размер кадра: вписать с полями, заполнить с обрезкой или растянуть',
  },
  inputs: { video: Port.video({ label: 'Source' }) },
  outputs: { video: Port.video({ label: 'Resized' }) },
  params: {
    width: Param.number({
      label: 'Width', default: 1280, min: 16, max: 3840, step: 2,
      integer: true, unit: 'px', slider: false, connectable: true,
    }),
    height: Param.number({
      label: 'Height', default: 720, min: 16, max: 3840, step: 2,
      integer: true, unit: 'px', slider: false, connectable: true,
    }),
    fit: Param.select({
      label: 'Fit',
      default: 'contain',
      options: [
        { value: 'contain', label: 'Contain' },
        { value: 'cover', label: 'Cover' },
        { value: 'stretch', label: 'Stretch' },
      ],
    }),
    background: Param.color({ label: 'Background', default: '#000000' }),
  },
  async processing({ inputs, params, ctx }) {
    const outPath = ctx.tempFile('.mp4');
    await ctx
      .ffmpeg()
      .input(inputs.video.path)
      .videoFilter(fitFilter(params.width, params.height, params.fit, ffColor(params.background)))
      .output(outPath)
      .run();
    return { video: outPath };
  },
});

export const CropNode = defineNode({
  id: 'video.crop',
  meta: {
    title: 'Crop',
    category: 'transform',
    icon: 'material-symbols:crop-rounded',
    description: 'Обрезка краёв кадра в процентах от исходного размера',
  },
  inputs: { video: Port.video({ label: 'Source' }) },
  outputs: { video: Port.video({ label: 'Cropped' }) },
  params: {
    left: Param.number({ label: 'Left', default: 0, min: 0, max: 95, step: 1, unit: '%' }),
    right: Param.number({ label: 'Right', default: 0, min: 0, max: 95, step: 1, unit: '%' }),
    top: Param.number({ label: 'Top', default: 0, min: 0, max: 95, step: 1, unit: '%' }),
    bottom: Param.number({ label: 'Bottom', default: 0, min: 0, max: 95, step: 1, unit: '%' }),
  },
  validate: (p) =>
    p.left + p.right > 95 || p.top + p.bottom > 95 ? 'После обрезки ничего не останется' : null,
  async processing({ inputs, params, ctx }) {
    const outPath = ctx.tempFile('.mp4');
    const w = (100 - params.left - params.right) / 100;
    const h = (100 - params.top - params.bottom) / 100;
    if (w <= 0 || h <= 0) throw new NodeError('После обрезки ничего не останется');
    await ctx
      .ffmpeg()
      .input(inputs.video.path)
      .videoFilter(
        `crop=trunc(iw*${w}/2)*2:trunc(ih*${h}/2)*2:iw*${params.left / 100}:ih*${params.top / 100}`,
      )
      .output(outPath)
      .run();
    return { video: outPath };
  },
});

const TURNS = { '0': null, '90': 'transpose=1', '180': 'hflip,vflip', '270': 'transpose=2' };

export const RotateNode = defineNode({
  id: 'video.rotate',
  meta: {
    title: 'Rotate & Flip',
    category: 'transform',
    icon: 'material-symbols:rotate-90-degrees-cw-outline-rounded',
    description: 'Поворот на прямой угол и зеркальное отражение',
  },
  inputs: { video: Port.video({ label: 'Source' }) },
  outputs: { video: Port.video({ label: 'Result' }) },
  params: {
    angle: Param.select({
      label: 'Rotate',
      default: '90',
      options: [
        { value: '0', label: '0°' },
        { value: '90', label: '90°' },
        { value: '180', label: '180°' },
        { value: '270', label: '270°' },
      ],
    }),
    flipX: Param.boolean({ label: 'Flip horizontally', default: false }),
    flipY: Param.boolean({ label: 'Flip vertically', default: false }),
  },
  async processing({ inputs, params, ctx }) {
    const turn = TURNS[params.angle];
    const outPath = ctx.tempFile('.mp4');
    await ctx
      .ffmpeg()
      .input(inputs.video.path)
      .videoFilter(
        ...(turn ? [turn] : []),
        ...(params.flipX ? ['hflip'] : []),
        ...(params.flipY ? ['vflip'] : []),
        EVEN,
      )
      .output(outPath)
      .run();
    return { video: outPath };
  },
});
