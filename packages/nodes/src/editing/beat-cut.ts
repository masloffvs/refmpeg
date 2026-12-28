import { defineNode, inList, NodeError, Param, Port, type MediaFile, type ProcessingContext } from '@remppeg/node-sdk';
import { parseLevels, type Level } from '../split/cuts.ts';
import { beats } from './beats.ts';
import { fitParam, frameOf, sizeParam } from './montage.ts';
import { join, piece } from './pieces.ts';

const MAX_SECONDS = 180;
const MAX_CUTS = 240;

/** The loudness of music in windows of 23 ms, fine enough to tell where a beat is. */
export async function pulse(ctx: ProcessingContext, music: MediaFile, progress: [number, number]): Promise<Level[]> {
  const report = ctx.tempFile('.txt');
  await ctx
    .ffmpeg()
    .input(music.path)
    .map('0:a:0')
    .audioFilter(
      'aresample=11025', 'aformat=channel_layouts=mono', 'asetnsamples=n=256:p=1', 'astats=metadata=1:reset=1',
      `ametadata=mode=print:key=lavfi.astats.Overall.RMS_level:file=${report}`,
    )
    .output(ctx.tempFile('.flac'))
    .run({ progress });
  return parseLevels(await ctx.readText(report));
}

export interface Shot {
  clip: number;
  /** Where in the clip it starts, s. */
  from: number;
  frames: number;
}

/**
 * The shots of a film of `seconds` cut on every `every`-th beat. The clips take turns, and each
 * goes on from where it was left; one that runs out starts over. Cuts are counted in frames from
 * the start of the film, so that rounding never piles up.
 */
export function shots(times: readonly number[], every: number, seconds: number, fps: number, lengths: readonly number[]): Shot[] {
  const end = Math.round(seconds * fps);
  const cuts = times.filter((_, i) => i % every === 0).map((time) => Math.round(time * fps)).filter((frame) => frame > 2 && frame < end - 2);
  const edges = [0, ...cuts, end];
  const used = lengths.map(() => 0);
  return edges.slice(1).map((to, i) => {
    const frames = to - edges[i]!;
    const clip = i % lengths.length;
    const need = frames / fps;
    const from = used[clip]! + need > lengths[clip]! ? 0 : used[clip]!;
    used[clip] = from + need;
    return { clip, from, frames };
  });
}

export const BeatCutNode = defineNode({
  id: 'video.beat-cut',
  meta: {
    title: 'Cut to the Beat',
    category: 'editing',
    icon: 'material-symbols:music-note-rounded',
    description: 'Режет клипы под музыку: склейки встают на её доли',
  },
  inputs: {
    music: Port.audio({ label: 'Music' }),
    ...Port.list('video', 'clip', { label: 'Clip', max: 20, min: 1 }),
  },
  outputs: { video: Port.video({ label: 'Result' }), tempo: Port.number({ label: 'Tempo, BPM' }) },
  params: {
    every: Param.select({
      label: 'Cut every',
      default: '2',
      options: [
        { value: '1', label: 'Долю' },
        { value: '2', label: '2 доли' },
        { value: '4', label: '4 доли' },
        { value: '8', label: '8 долей' },
      ],
    }),
    start: Param.number({ label: 'Music from', default: 0, min: 0, max: 600, step: 0.5, unit: 's', slider: false }),
    seconds: Param.number({
      label: 'Length', default: 0, min: 0, max: MAX_SECONDS, step: 1, unit: 's', slider: false,
      description: '0 — до конца музыки (не больше 3 минут)',
    }),
    size: sizeParam,
    fit: fitParam,
  },
  async processing({ inputs, params, ctx }) {
    const clips = inList<MediaFile>(inputs as never, 'clip');
    if (clips.length === 0) throw new NodeError('Подключите хотя бы один клип');
    const rest = (inputs.music.info.duration ?? 0) - params.start;
    const seconds = Math.min(params.seconds || MAX_SECONDS, rest);
    if (seconds < 1) throw new NodeError('Музыки после этого места не осталось');
    const found = beats(await pulse(ctx, inputs.music, [0, 8]));
    if (!found) throw new NodeError('В этой музыке не нашёлся ровный ритм');

    const frame = frameOf(clips[0]!, params.size, params.fit);
    const times = found.times.map((time) => time - params.start).filter((time) => time > 0);
    const list = shots(times, Number(params.every), seconds, frame.fps, clips.map((clip) => clip.info.duration ?? 0));
    if (list.length > MAX_CUTS) throw new NodeError(`Склеек выходит ${list.length}: режьте реже или сделайте ролик короче`);

    const total = list.reduce((sum, shot) => sum + shot.frames, 0) / frame.fps;
    const files: string[] = [];
    for (const [i, shot] of list.entries()) {
      files.push(await piece(ctx, clips[shot.clip]!, {
        ...frame, from: shot.from, frames: shot.frames,
        progress: [8 + (82 * i) / list.length, 8 + (82 * (i + 1)) / list.length],
      }));
    }
    const video = await join(ctx, files, total, { file: inputs.music, from: params.start, gain: 0, keep: false, duck: false }, [90, 100]);
    return { video, tempo: Number((60 / found.period).toFixed(1)) };
  },
});
