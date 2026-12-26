import { defineNode, NodeError, Param, Port } from '@remppeg/node-sdk';
import { random } from '../random.ts';

const RATE = 48000;
/** Catches what a boost or a sum pushes over full scale, without making anything else louder. */
// `latency` takes back the few milliseconds the limiter looks ahead by.
const LIMIT = 'alimiter=limit=0.97:level=false:latency=true';
const n = (value: number) => value.toFixed(5);

export const speedFilters = (factor: number, keepPitch: boolean): string[] =>
  keepPitch
    ? [`aresample=${RATE}`, `rubberband=tempo=${n(factor)}`]
    : // Like a tape played faster: the pitch goes up with the speed.
      [`aresample=${RATE}`, `asetrate=${Math.round(RATE * factor)}`, `aresample=${RATE}`];

export const pitchFilters = (semitones: number, natural: boolean): string[] => [
  `aresample=${RATE}`,
  `rubberband=pitch=${n(2 ** (semitones / 12))}:pitchq=quality${natural ? ':formant=preserved' : ''}`,
];

export const toneFilters = (bass: number, mid: number, treble: number): string[] => [
  `aresample=${RATE}`,
  `bass=g=${bass}:f=110`,
  `equalizer=f=1000:t=q:w=0.8:g=${mid}`,
  `treble=g=${treble}:f=6000`,
  LIMIT,
];

/** Each biquad takes 12 dB an octave; several in a row make a steeper wall. */
export function cutFilters(below: number | null, above: number | null, slope: number): string[] {
  const times = (filter: string) => Array<string>(slope / 12).fill(filter);
  return [
    `aresample=${RATE}`,
    ...(below === null ? [] : times(`highpass=f=${below}`)),
    ...(above === null ? [] : times(`lowpass=f=${above}`)),
  ];
}

const ONE_CHANNEL = 'aformat=channel_layouts=mono';
const band = (from: number, to: number) => [`highpass=f=${from}`, `highpass=f=${from}`, `lowpass=f=${to}`, `lowpass=f=${to}`];

export const VOICE_EFFECTS = {
  telephone: ['Телефон', [
    ONE_CHANNEL, ...band(300, 3400), 'acompressor=threshold=-20dB:ratio=4:attack=5:release=80:makeup=2',
    'acrusher=bits=8:mode=log:mix=0.4', 'aresample=8000', `aresample=${RATE}`, 'volume=3dB',
  ]],
  radio: ['Рация', [
    ONE_CHANNEL, ...band(500, 3000), 'acompressor=threshold=-28dB:ratio=12:attack=2:release=60:makeup=4',
    'acrusher=bits=6:mode=log:mix=0.6', 'volume=2dB',
  ]],
  megaphone: ['Мегафон', [
    ONE_CHANNEL, ...band(600, 4000), 'equalizer=f=1800:t=q:w=1.4:g=10', 'acompressor=threshold=-24dB:ratio=8:makeup=3',
    'acrusher=bits=7:mode=lin:mix=0.5', 'aecho=0.9:0.8:18:0.35',
  ]],
  wall: ['За стеной', ['lowpass=f=500', 'lowpass=f=500', 'volume=2dB']],
  underwater: ['Под водой', ['lowpass=f=600', 'lowpass=f=600', 'vibrato=f=6:d=0.5', 'aecho=0.8:0.8:40|70:0.4|0.3', 'volume=3dB']],
  echo: ['Эхо', ['aecho=0.8:0.75:280|560:0.45|0.22', 'volume=3dB']],
  hall: ['Большой зал', ['aecho=0.8:0.8:37|59|83|131|179|263:0.45|0.38|0.3|0.24|0.18|0.12']],
  robot: ['Робот', [
    ONE_CHANNEL, `afftfilt=real='hypot(re,im)':imag='0':win_size=512:overlap=0.75`, 'volume=10dB',
  ]],
} as const satisfies Record<string, readonly [string, readonly string[]]>;
export type VoiceEffect = keyof typeof VOICE_EFFECTS;

/** From `[0:a]` to `[a]`: the effect, with as much of the clean sound as `amount` leaves. */
export function voiceGraph(effect: VoiceEffect, amount: number): string[] {
  const wet = [...VOICE_EFFECTS[effect][1], LIMIT].join(',');
  const input = `[0:a]aresample=${RATE},aformat=sample_fmts=fltp:channel_layouts=stereo`;
  if (amount >= 100) return [`${input},${wet},aformat=channel_layouts=stereo[a]`];
  return [
    `${input},asplit=2[clean][dirty]`,
    `[dirty]${wet},aformat=sample_fmts=fltp:channel_layouts=stereo[wet]`,
    `[clean][wet]amix=inputs=2:duration=longest:normalize=0:weights='${n(1 - amount / 100)} ${n(amount / 100)}'[a]`,
  ];
}

/**
 * One channel plus and minus a late copy of itself. The two ears hear different things, yet added
 * back together they give exactly the sound that came in, so a phone speaker loses nothing.
 */
export function stereoGraph(width: number, delay: number): string[] {
  const share = n((width / 100) * 0.8);
  return [
    `[0:a]aresample=${RATE},aformat=sample_fmts=fltp:channel_layouts=mono,asplit=2[middle][copy]`,
    // Bass stays in the middle: low notes spread apart sound hollow.
    `[copy]adelay=${delay},highpass=f=180[side]`,
    `[middle][side]amerge=inputs=2,pan=stereo|c0=c0+${share}*c1|c1=c0-${share}*c1,${LIMIT}[a]`,
  ];
}

/** Where to cut a track from: anywhere, but leaving `margin` percent of it after the start. */
export function randomStart(duration: number, margin: number, take: number): number {
  // The length goes in too, so that different tracks of one network start at different places.
  const next = random(Math.imul(take, 0x9e3779b1) ^ Math.round(duration * 1000));
  return Math.floor(next() * duration * (1 - margin / 100) * 1000) / 1000;
}

const audio = { audio: Port.audio({ label: 'Source' }) };
const result = { audio: Port.audio({ label: 'Result' }) };

export const AudioSpeedNode = defineNode({
  id: 'audio.speed',
  meta: {
    title: 'Audio Speed',
    category: 'audio',
    icon: 'material-symbols:speed-rounded',
    description: 'Ускоряет или замедляет звук, сохраняя тональность или как на плёнке',
  },
  inputs: audio,
  outputs: result,
  params: {
    factor: Param.number({ label: 'Speed', default: 1.25, min: 0.25, max: 4, step: 0.05, unit: '×', connectable: true }),
    keepPitch: Param.boolean({ label: 'Keep pitch', default: true }),
  },
  async processing({ inputs, params, ctx }) {
    const outPath = ctx.tempFile('.flac');
    await ctx
      .ffmpeg()
      .input(inputs.audio.path)
      .audioFilter(...speedFilters(params.factor, params.keepPitch))
      .expectDuration((inputs.audio.info.duration ?? 0) / params.factor)
      .output(outPath)
      .run();
    return { audio: outPath };
  },
});

export const PitchNode = defineNode({
  id: 'audio.pitch',
  meta: {
    title: 'Pitch',
    category: 'audio',
    icon: 'material-symbols:music-note-rounded',
    description: 'Тональность выше или ниже, в полутонах; длительность не меняется',
  },
  inputs: audio,
  outputs: result,
  params: {
    semitones: Param.number({ label: 'Semitones', default: 3, min: -12, max: 12, step: 0.5, connectable: true }),
    natural: Param.boolean({ label: 'Natural voice', default: false }),
  },
  async processing({ inputs, params, ctx }) {
    const outPath = ctx.tempFile('.flac');
    await ctx
      .ffmpeg()
      .input(inputs.audio.path)
      .audioFilter(...pitchFilters(params.semitones, params.natural))
      .output(outPath)
      .run();
    return { audio: outPath };
  },
});

export const RandomStartNode = defineNode({
  id: 'audio.random-start',
  meta: {
    title: 'Random Start',
    category: 'audio',
    icon: 'material-symbols:shuffle-rounded',
    description: 'Начинает трек со случайного места, но не слишком близко к концу',
  },
  inputs: audio,
  outputs: { audio: Port.audio({ label: 'Result' }), start: Port.number({ label: 'Start, s' }) },
  params: {
    margin: Param.number({
      label: 'Keep before end', default: 30, min: 0, max: 99, unit: '%', connectable: true,
      description: 'Начало не окажется ближе этой доли трека к его концу',
    }),
    length: Param.optionalNumber({ label: 'Length, s (empty = to the end)', min: 0.1, max: 3600 }),
    fadeIn: Param.number({ label: 'Fade in', default: 0.2, min: 0, max: 10, step: 0.1, unit: 's' }),
    take: Param.number({
      label: 'Take', default: 1, min: 1, max: 999999, integer: true, slider: false, connectable: true,
      description: 'Другой номер — другое место',
    }),
  },
  async processing({ inputs, params, ctx }) {
    const duration = inputs.audio.info.duration;
    if (!duration) throw new NodeError('Не удалось узнать длительность трека');
    const start = randomStart(duration, params.margin, params.take);
    const length = Math.min(params.length ?? duration, duration - start);
    const outPath = ctx.tempFile('.flac');
    await ctx
      .ffmpeg()
      .input(inputs.audio.path, '-ss', String(start))
      .audioFilter(params.fadeIn > 0 ? `afade=t=in:st=0:d=${params.fadeIn}` : 'anull')
      .setDuration(length)
      .output(outPath)
      .run();
    return { audio: outPath, start };
  },
});

export const ToneNode = defineNode({
  id: 'audio.tone',
  meta: {
    title: 'Bass & Treble',
    category: 'audio',
    icon: 'material-symbols:graphic-eq-rounded',
    description: 'Эквалайзер из трёх полос: бас, середина и верха',
  },
  inputs: audio,
  outputs: result,
  params: {
    bass: Param.number({ label: 'Bass', default: 8, min: -24, max: 24, step: 0.5, unit: 'dB', connectable: true }),
    mid: Param.number({ label: 'Mid', default: 0, min: -24, max: 24, step: 0.5, unit: 'dB' }),
    treble: Param.number({ label: 'Treble', default: 0, min: -24, max: 24, step: 0.5, unit: 'dB' }),
  },
  async processing({ inputs, params, ctx }) {
    const outPath = ctx.tempFile('.flac');
    await ctx
      .ffmpeg()
      .input(inputs.audio.path)
      .audioFilter(...toneFilters(params.bass, params.mid, params.treble))
      .output(outPath)
      .run();
    return { audio: outPath };
  },
});

export const CutNode = defineNode({
  id: 'audio.cut',
  meta: {
    title: 'Cut Frequencies',
    category: 'audio',
    icon: 'material-symbols:filter-alt-outline',
    description: 'Отрезает верха, низы или и то и другое',
  },
  inputs: audio,
  outputs: result,
  params: {
    above: Param.optionalNumber({ label: 'Cut above, Hz', min: 100, max: 20000, integer: true }),
    below: Param.optionalNumber({ label: 'Cut below, Hz', min: 20, max: 10000, integer: true }),
    slope: Param.select({
      label: 'Slope',
      default: '24',
      options: [
        { value: '12', label: 'Soft, 12 dB/oct' },
        { value: '24', label: '24 dB/oct' },
        { value: '48', label: 'Steep, 48 dB/oct' },
      ],
    }),
  },
  validate: (params) =>
    params.above !== null && params.below !== null && params.below >= params.above
      ? 'Cut below должен быть меньше Cut above'
      : null,
  async processing({ inputs, params, ctx }) {
    const outPath = ctx.tempFile('.flac');
    // With nothing filled in this is the plain "take the highs off".
    const above = params.above ?? (params.below === null ? 3000 : null);
    await ctx
      .ffmpeg()
      .input(inputs.audio.path)
      .audioFilter(...cutFilters(params.below, above, Number(params.slope)))
      .output(outPath)
      .run();
    return { audio: outPath };
  },
});

export const VoiceEffectNode = defineNode({
  id: 'audio.voice-effect',
  meta: {
    title: 'Voice Effect',
    category: 'audio',
    icon: 'material-symbols:phone-in-talk-outline-rounded',
    description: 'Голос как по телефону, в рацию, в мегафон, за стеной, под водой, с эхом и другие',
  },
  inputs: audio,
  outputs: result,
  params: {
    effect: Param.select<VoiceEffect>({
      label: 'Effect',
      default: 'telephone',
      options: (Object.keys(VOICE_EFFECTS) as VoiceEffect[]).map((value) => ({ value, label: VOICE_EFFECTS[value][0] })),
    }),
    amount: Param.number({ label: 'Amount', default: 100, min: 0, max: 100, step: 5, unit: '%', connectable: true }),
  },
  async processing({ inputs, params, ctx }) {
    const outPath = ctx.tempFile('.flac');
    await ctx
      .ffmpeg()
      .input(inputs.audio.path)
      .complexFilter(...voiceGraph(params.effect, params.amount))
      .map('[a]')
      .output(outPath)
      .run();
    return { audio: outPath };
  },
});

export const StereoNode = defineNode({
  id: 'audio.stereo',
  meta: {
    title: 'Mono to Stereo',
    category: 'audio',
    icon: 'material-symbols:surround-sound-outline-rounded',
    description: 'Делает из моно объёмное стерео; при сведении обратно в моно звук не портится',
  },
  inputs: audio,
  outputs: { audio: Port.audio({ label: 'Stereo' }) },
  params: {
    width: Param.number({ label: 'Width', default: 60, min: 0, max: 100, step: 5, unit: '%', connectable: true }),
    delay: Param.number({ label: 'Delay', default: 14, min: 4, max: 40, step: 1, unit: 'ms' }),
  },
  async processing({ inputs, params, ctx }) {
    const outPath = ctx.tempFile('.flac');
    await ctx
      .ffmpeg()
      .input(inputs.audio.path)
      .complexFilter(...stereoGraph(params.width, params.delay))
      .map('[a]')
      .output(outPath)
      .run();
    return { audio: outPath };
  },
});
