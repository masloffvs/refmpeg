import { defineNode, NodeError, Param, Port } from '@remppeg/node-sdk';
import { z } from 'zod';
import { even } from '../filters.ts';
import { lensGraph } from './graph.ts';
import { NEUTRAL, PRESET_OPTIONS, PRESETS, scaled, type LensProfile, type Preset } from './profile.ts';

export * from './graph.ts';
export * from './profile.ts';

const preset = (label: string) => Param.select<Preset>({ label, default: 'iphone-main', options: PRESET_OPTIONS });
const own = (label: string, min: number, max: number) =>
  Param.optionalNumber({ label, min, max, integer: true });

/** What a lens wire carries: all the numbers, so that the camera needs no preset of its own. */
const profile = z.object(
  Object.fromEntries(Object.entries(NEUTRAL).map(([key, value]) => [key, typeof value === 'boolean' ? z.boolean() : z.number()])),
);
function readLens(text: string): LensProfile {
  try {
    return profile.parse(JSON.parse(text)) as unknown as LensProfile;
  } catch {
    throw new NodeError('Во вход Lens подключают только ноду Lens');
  }
}

export const LensNode = defineNode({
  id: 'optics.lens',
  runtime: 'inline',
  meta: {
    title: 'Lens',
    category: 'optics',
    icon: 'material-symbols:camera-outline-rounded',
    description: 'Свой объектив: берёт пресет за основу, заполненные поля заменяют его значения',
  },
  inputs: {},
  outputs: { lens: Port.string({ label: 'Lens' }) },
  params: {
    base: preset('Based on'),
    distortion: own('Distortion (−50…100)', -50, 100),
    fringe: own('Color fringes', 0, 100),
    vignette: own('Vignette', 0, 100),
    softness: own('Soft edges', 0, 100),
    glow: own('Glow', 0, 100),
    flare: own('Anamorphic flare', 0, 100),
    resolution: own('Detail %', 10, 100),
    grain: own('Grain', 0, 100),
    warmth: own('Warmth', -100, 100),
    saturation: own('Saturation %', 0, 200),
    contrast: own('Contrast %', 50, 150),
    sharpen: own('Sharpen', 0, 100),
  },
  processing({ params: { base, ...changes } }) {
    const given = Object.fromEntries(Object.entries(changes).filter(([, value]) => value !== null));
    return { lens: JSON.stringify({ ...PRESETS[base][1], ...given }) };
  },
});

export const CameraOpticsNode = defineNode({
  id: 'optics.camera',
  meta: {
    title: 'Camera Optics',
    category: 'optics',
    icon: 'material-symbols:photo-camera-outline-rounded',
    description: 'Пропускает видео через объектив: iPhone, экшн-камера, фишай, кино, плёнка и другие',
  },
  inputs: {
    video: Port.video({ label: 'Source' }),
    lens: Port.string({ label: 'Lens', optional: true }),
  },
  outputs: { video: Port.video({ label: 'Result' }) },
  params: {
    camera: preset('Camera (without Lens)'),
    strength: Param.number({ label: 'Strength', default: 100, min: 0, max: 100, step: 5, unit: '%', connectable: true }),
  },
  async processing({ inputs, params, ctx }) {
    const { path, info } = inputs.video;
    const lens = scaled(inputs.lens === undefined ? PRESETS[params.camera][1] : readLens(inputs.lens), params.strength);
    const width = even(info.width ?? 1280);
    const height = even(info.height ?? 720);
    const outPath = ctx.tempFile('.mp4');
    await ctx
      .ffmpeg()
      .input(path)
      .complexFilter(...lensGraph(lens, width, height, info.fps ?? 30))
      .map('[v]', ...(info.hasAudio ? ['0:a'] : []))
      .output(outPath, { audio: info.audioCodec === 'aac' ? 'copy' : 'aac' })
      .run();
    return { video: outPath };
  },
});
