import { defineNode, NodeError, Param, Port } from '@remppeg/node-sdk';
import { loudness } from '../split/index.ts';
import type { Level } from '../split/cuts.ts';

const MAX_SECONDS = 600;

export interface Pauses {
  /** How far below the loud parts of the speech a sound still counts as speech, dB. */
  sensitivity: number;
  /** A pause shorter than this stays, s. */
  minPause: number;
  /** What is kept on both sides of speech, s: consonants are quiet. */
  padding: number;
}

/** The stretches of a recording that somebody speaks in, in whole frames. */
export function speechFrames(levels: readonly Level[], duration: number, fps: number, pauses: Pauses): [number, number][] {
  const decibels = (power: number) => 10 * Math.log10(power + 1e-12);
  // Below −55 dB there is only the hiss of a room.
  const heard = levels.map((level) => decibels(level.power)).filter((db) => db > -55).sort((a, b) => a - b);
  if (heard.length === 0) return [];
  // The loud parts of this very recording are the measure: some people whisper into a phone.
  const threshold = Math.max(-55, heard[Math.floor(heard.length * 0.9)]! - pauses.sensitivity);
  const window = levels.length > 1 ? levels[1]!.at - levels[0]!.at : 0.05;
  const spoken: [number, number][] = [];
  for (const level of levels) {
    if (decibels(level.power) < threshold) continue;
    const last = spoken.at(-1);
    if (last && level.at - last[1] < pauses.minPause) last[1] = level.at + window;
    else spoken.push([level.at, level.at + window]);
  }
  const total = Math.floor(duration * fps);
  const found: [number, number][] = [];
  for (const [start, end] of spoken) {
    const from = Math.max(0, Math.floor((start - pauses.padding) * fps));
    const to = Math.min(total, Math.ceil((end + pauses.padding) * fps));
    if (to <= from) continue;
    const last = found.at(-1);
    if (last && from <= last[1]) last[1] = Math.max(last[1], to);
    else found.push([from, to]);
  }
  return found;
}

/** `a+b+c` as a balanced tree: ffmpeg's expressions have a limit on how deep they nest. */
export function sum(terms: readonly string[]): string {
  if (terms.length === 1) return terms[0]!;
  const half = Math.ceil(terms.length / 2);
  return `(${sum(terms.slice(0, half))}+${sum(terms.slice(half))})`;
}

/** Chains that keep only these frames, and the sound that goes with them: `[v]` and `[a]`. */
export function keepChains(spans: readonly [number, number][], fps: number): string[] {
  const chains = [
    `[0:v]fps=${fps},select='${sum(spans.map(([from, to]) => `between(n,${from},${to - 1})`))}',setpts=N/(${fps})/TB,format=yuv420p[v]`,
  ];
  const labels = spans.map((_, i) => `s${i}`);
  chains.push(`[0:a]aresample=48000,aformat=channel_layouts=stereo,asplit=${spans.length}${labels.map((l) => `[${l}]`).join('')}`);
  spans.forEach(([from, to], i) => {
    const length = (to - from) / fps;
    // A few milliseconds of fade on both ends, or every joint would click.
    chains.push(
      `[s${i}]atrim=start=${(from / fps).toFixed(5)}:end=${(to / fps).toFixed(5)},asetpts=PTS-STARTPTS,`
        + `afade=t=in:d=0.005,afade=t=out:st=${Math.max(0, length - 0.005).toFixed(5)}:d=0.005[p${i}]`,
    );
  });
  chains.push(`${spans.map((_, i) => `[p${i}]`).join('')}concat=n=${spans.length}:v=0:a=1[a]`);
  return chains;
}

export const JumpCutNode = defineNode({
  id: 'video.jump-cut',
  meta: {
    title: 'Jump Cut',
    category: 'editing',
    icon: 'material-symbols:content-cut-rounded',
    description: 'Вырезает паузы из говорящей головы и отдаёт один плотный ролик (до 10 минут)',
  },
  inputs: {
    video: Port.video({ label: 'Video' }),
    audio: Port.audio({ label: 'Cut by (optional)', optional: true }),
  },
  outputs: { video: Port.video({ label: 'Result' }), removed: Port.number({ label: 'Removed, s' }) },
  params: {
    minPause: Param.number({ label: 'Pause longer than', default: 0.4, min: 0.15, max: 3, step: 0.05, unit: 's' }),
    padding: Param.number({ label: 'Keep around speech', default: 80, min: 0, max: 500, step: 10, integer: true, unit: 'ms' }),
    sensitivity: Param.number({
      label: 'Sensitivity', default: 25, min: 10, max: 45, step: 1, unit: 'dB',
      description: 'Насколько тише речи звук ещё считается речью: меньше — режет смелее',
    }),
  },
  async processing({ inputs, params, ctx }) {
    const { info, path } = inputs.video;
    const duration = info.duration ?? 0;
    if (duration > MAX_SECONDS + 0.5) throw new NodeError(`Видео длиннее 10 минут: ${(duration / 60).toFixed(1)} мин`);
    if (!info.hasAudio) throw new NodeError('В видео нет звука: паузы искать не в чем');
    const fps = info.fps ?? 30;
    const spans = speechFrames(await loudness(ctx, inputs.audio ?? inputs.video), duration, fps, {
      sensitivity: params.sensitivity, minPause: params.minPause, padding: params.padding / 1000,
    });
    if (spans.length === 0) throw new NodeError('В записи не нашлось речи');
    const kept = spans.reduce((total, [from, to]) => total + to - from, 0) / fps;
    // Hundreds of cuts make a graph longer than one argument of a command may be: it goes into a file.
    const graph = await ctx.writeText('.txt', keepChains(spans, fps).join(';\n'));
    const outPath = ctx.tempFile('.mp4');
    await ctx
      .ffmpeg()
      .input(path)
      .outputOptions('-/filter_complex', graph)
      .map('[v]', '[a]')
      .expectDuration(kept)
      .output(outPath)
      .run({ progress: [15, 100] });
    return { video: outPath, removed: Number(Math.max(0, duration - kept).toFixed(2)) };
  },
});
