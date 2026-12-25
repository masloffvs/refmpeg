import { defineNode, Param, Port } from '@remppeg/node-sdk';
import { EVEN } from '../filters.ts';

export const ColorNode = defineNode({
  id: 'color.grade',
  meta: {
    title: 'Color Grade',
    category: 'color',
    icon: 'material-symbols:tune-rounded',
    description: 'Экспозиция, контраст, насыщенность, температура и тон',
  },
  inputs: { video: Port.video({ label: 'Source' }) },
  outputs: { video: Port.video({ label: 'Graded' }) },
  params: {
    brightness: Param.number({ label: 'Brightness', default: 0, min: -0.5, max: 0.5, step: 0.01 }),
    contrast: Param.number({ label: 'Contrast', default: 1, min: 0, max: 2, step: 0.01 }),
    saturation: Param.number({ label: 'Saturation', default: 1, min: 0, max: 3, step: 0.01 }),
    gamma: Param.number({ label: 'Gamma', default: 1, min: 0.2, max: 3, step: 0.01 }),
    temperature: Param.number({
      label: 'Temperature', default: 6500, min: 2000, max: 12000, step: 100, unit: 'K',
    }),
    hue: Param.number({ label: 'Hue', default: 0, min: -180, max: 180, step: 1, unit: '°' }),
  },
  async processing({ inputs, params: p, ctx }) {
    const filters = [
      `eq=brightness=${p.brightness}:contrast=${p.contrast}:saturation=${p.saturation}:gamma=${p.gamma}`,
    ];
    if (p.hue !== 0) filters.push(`hue=h=${p.hue}`);
    if (p.temperature !== 6500) filters.push(`colortemperature=temperature=${p.temperature}`);
    const outPath = ctx.tempFile('.mp4');
    await ctx
      .ffmpeg()
      .input(inputs.video.path)
      .videoFilter(...filters, EVEN)
      .output(outPath)
      .run();
    return { video: outPath };
  },
});

export const BlurNode = defineNode({
  id: 'color.blur',
  meta: {
    title: 'Blur',
    category: 'color',
    icon: 'material-symbols:blur-on-rounded',
    description: 'Гауссово размытие всего кадра',
  },
  inputs: { video: Port.video({ label: 'Source' }) },
  outputs: { video: Port.video({ label: 'Blurred' }) },
  params: {
    radius: Param.number({
      label: 'Radius', default: 12, min: 0.5, max: 80, step: 0.5, unit: 'px', connectable: true,
    }),
  },
  async processing({ inputs, params, ctx }) {
    const outPath = ctx.tempFile('.mp4');
    await ctx
      .ffmpeg()
      .input(inputs.video.path)
      .videoFilter(`gblur=sigma=${params.radius}`, EVEN)
      .output(outPath)
      .run();
    return { video: outPath };
  },
});
