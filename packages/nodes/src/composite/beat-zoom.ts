/** A picture that pulses with the music, on nothing: what it is laid over shows around it. */
import { defineNode, NodeError, Param, Port } from '@remppeg/node-sdk';
import { pulse } from '../editing/beat-cut.ts';
import { accents, beats } from '../editing/beats.ts';
import { sum } from '../editing/jump-cut.ts';
import { even } from '../filters.ts';

const MAX_SECONDS = 60;

export type Shape = 'punch' | 'breathe' | 'alternate';

/** From 0 (rest) to 1 (closest) at time `t`, for hits of the music at `times`. */
export function envelope(times: readonly number[], shape: Shape, t: string, end: number): string {
  if (times.length === 0) return '0';
  const terms = times.map((at, i) => {
    const next = times[i + 1] ?? end;
    const length = Math.max(0.05, next - at);
    const u = `(${t}-${at.toFixed(3)})`;
    const here = `between(${t},${at.toFixed(3)},${(next - 0.001).toFixed(3)})`;
    // Out at once and back slowly; there and back between two hits; or a step there on one and back on the next.
    if (shape === 'punch') return `${here}*min(1,${u}/0.04)*exp(-4*${u}/${length.toFixed(3)})`;
    if (shape === 'breathe') return `${here}*(1-cos(2*PI*${u}/${length.toFixed(3)}))/2`;
    const step = `(1-pow(1-clip(${u}/${Math.min(0.18, length).toFixed(3)},0,1),3))`;
    return `${here}*${i % 2 === 0 ? step : `(1-${step})`}`;
  });
  return sum(terms);
}

/** A `perspective` filter that brings the middle of the frame closer by up to `amount`, smoothly. */
export function pulseFilter(times: readonly number[], shape: Shape, amount: number, fps: number, seconds: number): string {
  const zoom = `(1+${amount.toFixed(3)}*${envelope(times, shape, `(on/${fps})`, seconds)})`;
  const left = `(W/2-W/2/${zoom})`;
  const right = `(W/2+W/2/${zoom})`;
  const top = `(H/2-H/2/${zoom})`;
  const bottom = `(H/2+H/2/${zoom})`;
  const corners = [left, top, right, top, left, bottom, right, bottom];
  const names = ['x0', 'y0', 'x1', 'y1', 'x2', 'y2', 'x3', 'y3'];
  return `perspective=${names.map((name, i) => `${name}='${corners[i]}'`).join(':')}:sense=source:eval=frame:interpolation=cubic`;
}

export const BeatZoomNode = defineNode({
  id: 'composite.beat-zoom',
  meta: {
    title: 'Beat Zoom',
    category: 'composite',
    icon: 'material-symbols:motion-photos-on-outline-rounded',
    description: 'Картинка на прозрачном фоне, которая зумится туда-сюда под бит музыки',
  },
  inputs: {
    image: Port.image({ label: 'Picture' }),
    audio: Port.audio({ label: 'Music', accepts: ['video'] }),
  },
  outputs: { video: Port.video({ label: 'Result (alpha)' }), tempo: Port.number({ label: 'Tempo, BPM' }) },
  params: {
    fps: Param.select({
      label: 'Frames a second', default: '30',
      options: [{ value: '30', label: '30 fps' }, { value: '60', label: '60 fps' }],
    }),
    size: Param.select({
      label: 'Canvas', default: '1080x1920',
      options: [
        { value: '1080x1920', label: '1080 × 1920' },
        { value: '1080x1080', label: '1080 × 1080' },
        { value: '1920x1080', label: '1920 × 1080' },
        { value: '720x1280', label: '720 × 1280' },
      ],
    }),
    scale: Param.number({ label: 'Picture size', default: 60, min: 5, max: 100, step: 1, integer: true, unit: '%' }),
    zoom: Param.number({ label: 'Zoom', default: 25, min: 1, max: 200, step: 1, integer: true, unit: '%' }),
    shape: Param.select({
      label: 'Movement', default: 'punch',
      options: [
        { value: 'punch', label: 'Удар: рывок и плавно назад' },
        { value: 'breathe', label: 'Волна: туда-сюда плавно' },
        { value: 'alternate', label: 'Качели: удар туда, удар обратно' },
      ],
    }),
    sync: Param.select({
      label: 'Follow', default: 'tempo',
      options: [{ value: 'tempo', label: 'Ровный темп' }, { value: 'hits', label: 'Сильные удары' }],
    }),
    every: Param.select({
      label: 'Every', default: '1',
      options: [{ value: '1', label: 'Долю' }, { value: '2', label: '2 доли' }, { value: '4', label: '4 доли' }],
    }),
    start: Param.number({ label: 'Music from', default: 0, min: 0, max: 3600, step: 0.5, unit: 's', slider: false }),
    seconds: Param.number({
      label: 'Length', default: 15, min: 0, max: MAX_SECONDS, step: 1, unit: 's', slider: false,
      description: '0 — вся музыка, но не больше минуты',
    }),
    sound: Param.boolean({ label: 'With the music', default: true }),
  },
  async processing({ inputs, params, ctx }) {
    const rest = (inputs.audio.info.duration ?? 0) - params.start;
    const seconds = Math.min(params.seconds || MAX_SECONDS, rest);
    if (seconds < 0.5) throw new NodeError('Музыки после этого места не осталось');
    const levels = await pulse(ctx, inputs.audio, [0, 15]);
    const found = beats(levels);
    const heard = params.sync === 'tempo' ? (found?.times ?? []) : accents(levels, 0.04);
    const times = heard
      // Two hits closer than a fifth of a second would only shake the picture.
      .reduce<number[]>((all, time) => (time - (all.at(-1) ?? -1) >= 0.2 ? [...all, time] : all), [])
      .filter((_, i) => i % Number(params.every) === 0)
      .map((time) => time - params.start)
      .filter((time) => time >= 0 && time < seconds);
    if (times.length === 0) {
      throw new NodeError(params.sync === 'tempo' ? 'Ровный ритм не нашёлся: переключите «Follow» на сильные удары' : 'Ударов в этой музыке не нашлось');
    }

    const fps = Number(params.fps);
    const [width, height] = params.size.split('x').map(Number) as [number, number];
    const box = (side: number) => even((side * params.scale) / 100);
    // The graph grows with every hit, past what one argument of a command may hold: it goes into a file.
    const chains = [
      `[0:v]scale=${box(width)}:${box(height)}:force_original_aspect_ratio=decrease,format=rgba,`
        + `pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=black@0,format=yuva444p,`
        + `${pulseFilter(times, params.shape, params.zoom / 100, fps, seconds)},setsar=1[v]`,
    ];
    if (params.sound) chains.push(`[1:a]atrim=start=${params.start.toFixed(3)},asetpts=PTS-STARTPTS,aresample=48000[a]`);
    const graph = await ctx.writeText('.txt', chains.join(';\n'));
    const outPath = ctx.tempFile('.mov');
    const command = ctx.ffmpeg().input(inputs.image.path, '-framerate', String(fps), '-loop', '1');
    if (params.sound) command.input(inputs.audio.path);
    command
      .map('[v]', ...(params.sound ? ['[a]'] : []))
      .setDuration(seconds)
      .output(outPath, params.sound ? {} : { audio: 'none' })
      .outputOptions('-/filter_complex', graph, '-profile:v', '4444', '-pix_fmt', 'yuva444p10le', '-r', String(fps));
    await command.run({ progress: [15, 100] });
    return { video: outPath, tempo: found ? Number((60 / found.period).toFixed(1)) : 0 };
  },
});
