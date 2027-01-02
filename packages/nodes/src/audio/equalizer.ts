/** A ten band graphic equalizer, one band an octave. */
import { defineNode, Param, Port, type EqualizerPreset } from '@remppeg/node-sdk';

const RATE = 48000;
export const EQ_FREQUENCIES = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000] as const;
/** How far a band goes up or down, dB. */
export const EQ_LIMIT = 18;
/** Makes a band about an octave wide, so that neighbours blend into one curve. */
const Q = 1.41;

export const EQ_PRESETS: readonly EqualizerPreset[] = [
  { label: 'Ровно', gains: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { label: 'Больше баса', gains: [6, 7, 5.5, 3, 1, 0, 0, 0, 0, 0] },
  { label: 'Голос чётче', gains: [-12, -8, -3, -2, -1, 1, 3, 4, 2, 0] },
  { label: 'Тёплый голос', gains: [-6, -2, 2, 3, 1, 0, -1, -2, -2, -3] },
  { label: 'Ярче', gains: [0, 0, 0, 0, 0, 0, 1.5, 3.5, 5, 6] },
  { label: 'Бас и верха', gains: [6, 5, 3, 0, -2, -3, -1, 2, 4.5, 5.5] },
  { label: 'Убрать бубнёж', gains: [0, 0, -2, -5, -4, -1, 0, 1, 0, 0] },
  { label: 'Убрать резкость', gains: [0, 0, 0, 0, 0, 0, -2, -4.5, -3.5, -1] },
];

export function equalizerFilters(bands: readonly number[], gain: number): string[] {
  return [
    // In floating point: whatever a boost pushes over full scale is left for the limiter, not clipped.
    `aresample=${RATE}`,
    'aformat=sample_fmts=dblp',
    ...EQ_FREQUENCIES.flatMap((f, i) => (bands[i] ? [`equalizer=f=${f}:t=q:w=${Q}:g=${bands[i]}`] : [])),
    ...(gain ? [`volume=${gain}dB`] : []),
    'alimiter=limit=0.97:level=false:latency=true',
  ];
}

/**
 * How many dB the bands together add at frequency `at`: the same peaking biquad as FFmpeg's
 * `equalizer` filter, so that the curve drawn in the editor is the curve that is heard.
 */
export function equalizerResponse(bands: readonly number[], at: number): number {
  const w = (2 * Math.PI * at) / RATE;
  const power = (c0: number, c1: number, c2: number) =>
    (c0 + c1 * Math.cos(w) + c2 * Math.cos(2 * w)) ** 2 + (c1 * Math.sin(w) + c2 * Math.sin(2 * w)) ** 2;
  return EQ_FREQUENCIES.reduce<number>((sum, f, i) => {
    const amplitude = 10 ** ((bands[i] ?? 0) / 40);
    const centre = (2 * Math.PI * f) / RATE;
    const alpha = Math.sin(centre) / (2 * Q);
    const middle = -2 * Math.cos(centre);
    return sum + 10 * Math.log10(
      power(1 + alpha * amplitude, middle, 1 - alpha * amplitude) /
      power(1 + alpha / amplitude, middle, 1 - alpha / amplitude),
    );
  }, 0);
}

export const EqualizerNode = defineNode({
  id: 'audio.equalizer',
  meta: {
    title: 'Equalizer',
    category: 'audio',
    icon: 'material-symbols:tune-rounded',
    description: 'Графический эквалайзер на 10 полос с пресетами: от гула до воздуха (equalizer / EQ)',
  },
  inputs: { audio: Port.audio({ label: 'Source' }) },
  outputs: { audio: Port.audio({ label: 'Result' }) },
  params: {
    bands: Param.equalizer({
      label: 'Bands', frequencies: EQ_FREQUENCIES, limit: EQ_LIMIT, presets: EQ_PRESETS,
      default: EQ_FREQUENCIES.map(() => 0),
    }),
    gain: Param.number({
      label: 'Output gain', default: 0, min: -24, max: 24, step: 0.5, unit: 'dB', connectable: true,
    }),
  },
  async processing({ inputs, params, ctx }) {
    const outPath = ctx.tempFile('.flac');
    await ctx
      .ffmpeg()
      .input(inputs.audio.path)
      .audioFilter(...equalizerFilters(params.bands, params.gain))
      .output(outPath)
      .run();
    return { audio: outPath };
  },
});
