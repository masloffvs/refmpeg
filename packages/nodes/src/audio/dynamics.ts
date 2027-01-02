/** Nodes that work on the level of a sound over time. */
import { defineNode, Param, Port } from '@remppeg/node-sdk';

const RATE = 48000;
const LIMIT = 'alimiter=limit=0.97:level=false:latency=true';

export interface Compression {
  threshold: number;
  ratio: number;
  attack: number;
  release: number;
  makeup: number;
}

export function compressorFilters({ threshold, ratio, attack, release, makeup }: Compression): string[] {
  return [
    `aresample=${RATE}`,
    'aformat=sample_fmts=dblp',
    `acompressor=threshold=${threshold}dB:ratio=${ratio}:attack=${attack}:release=${release}:makeup=${makeup}dB`,
    LIMIT,
  ];
}

export const CompressorNode = defineNode({
  id: 'audio.compressor',
  meta: {
    title: 'Compressor',
    category: 'audio',
    icon: 'material-symbols:compress-rounded',
    description: 'Выравнивает громкость: прижимает громкие места, и тихие становятся слышнее (compressor / dynamics)',
  },
  inputs: { audio: Port.audio({ label: 'Source' }) },
  outputs: { audio: Port.audio({ label: 'Result' }) },
  params: {
    threshold: Param.number({
      label: 'Threshold', default: -20, min: -60, max: 0, step: 1, unit: 'dB', connectable: true,
      description: 'Всё громче этого уровня прижимается',
    }),
    ratio: Param.number({
      label: 'Ratio', default: 4, min: 1, max: 20, step: 0.5, unit: ': 1',
      description: 'Во сколько раз: 2 — мягко, 10 и выше — как ограничитель',
    }),
    makeup: Param.number({
      label: 'Make-up gain', default: 6, min: 0, max: 30, step: 0.5, unit: 'dB',
      description: 'Возвращает громкость после сжатия',
    }),
    attack: Param.number({ label: 'Attack', default: 10, min: 0.1, max: 500, step: 1, unit: 'ms', slider: false }),
    release: Param.number({ label: 'Release', default: 200, min: 10, max: 3000, step: 10, unit: 'ms', slider: false }),
  },
  async processing({ inputs, params, ctx }) {
    const outPath = ctx.tempFile('.flac');
    await ctx.ffmpeg().input(inputs.audio.path).audioFilter(...compressorFilters(params)).output(outPath).run();
    return { audio: outPath };
  },
});
