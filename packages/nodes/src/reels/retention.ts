import { defineNode, Param, Port, type MediaFile } from '@remppeg/node-sdk';
import { frameChanges, shotCuts, stillStretches, type Change } from '../analysis/changes.ts';
import { readScreenText, spread, visionModel, type Seen } from '../analysis/screen-text.ts';
import { even } from '../filters.ts';
import { loudness } from '../split/index.ts';
import type { Level } from '../split/cuts.ts';

export interface Facts {
  duration: number;
  width: number;
  height: number;
  /** Null when the video has no sound at all. */
  levels: readonly Level[] | null;
  changes: readonly Change[];
  /** Null when nobody read the frames. */
  texts: readonly Seen[] | null;
}

const decibels = (power: number) => 10 * Math.log10(power + 1e-12);
const clock = (seconds: number) => `${seconds.toFixed(1)} с`;

/** Stretches of at least `seconds` below `floor` dB. */
function silences(levels: readonly Level[], seconds: number, floor: number): [number, number][] {
  const found: [number, number][] = [];
  let from: number | null = null;
  const window = levels.length > 1 ? levels[1]!.at - levels[0]!.at : 0.05;
  for (const [i, level] of levels.entries()) {
    const quiet = decibels(level.power) < floor;
    if (quiet) from ??= level.at;
    if (from !== null && (!quiet || i === levels.length - 1)) {
      const to = quiet ? level.at + window : level.at;
      if (to - from >= seconds) found.push([from, to]);
      from = null;
    }
  }
  return found;
}

/** What may make somebody swipe away, the first seconds first. */
export function judge({ duration, width, height, levels, changes, texts }: Facts): string[] {
  const problems: string[] = [];
  if (Math.abs(width / height - 9 / 16) > 0.02) {
    problems.push(`Кадр ${width}×${height}, а не 9:16: в ленте вокруг него будут поля или обрезка`);
  }
  if (duration > 90) problems.push(`Ролик длиной ${Math.round(duration)} с: длиннее 90 с досматривают заметно реже`);

  if (!levels) problems.push('В ролике нет звука');
  else {
    const loud = levels.map((level) => decibels(level.power)).sort((a, b) => a - b)[Math.floor(levels.length * 0.9)] ?? -120;
    if (loud < -24) problems.push(`Звук тихий (громкие места около ${Math.round(loud)} дБ): поднимите громкость`);
    const floor = Math.max(-50, loud - 30);
    const first = levels.find((level) => decibels(level.power) >= floor);
    if (first && first.at > 0.5) problems.push(`Первые ${clock(first.at)} тишина: начните сразу со звука`);
    for (const [from, to] of silences(levels, 1.2, floor).filter(([from]) => from > 0.5)) {
      if (to < duration - 0.3) problems.push(`${clock(from)}–${clock(to)}: пауза, вырежьте её (нода Jump Cut)`);
    }
  }

  const cuts = shotCuts(changes);
  const stills = stillStretches(changes, 1.5);
  if (stills.some(([from]) => from < 0.3) && !cuts.some((cut) => cut < 1.5)) {
    problems.push('Первые 1,5 с картинка стоит на месте: добавьте движение, наезд или склейку');
  }
  for (const [from, to] of stills.filter(([from, to]) => from >= 0.3 && to - from >= 3)) {
    problems.push(`${clock(from)}–${clock(to)}: картинка не меняется`);
  }
  const edges = [0, ...cuts, duration];
  for (let i = 1; i < edges.length; i++) {
    if (edges[i]! - edges[i - 1]! > 10) {
      problems.push(`${clock(edges[i - 1]!)}–${clock(edges[i]!)}: долго без склеек и наездов (ноды Face Zoom, Jump Cut)`);
    }
  }

  if (texts) {
    if (!texts.some((seen) => seen.at < 2)) {
      problems.push('В первые 2 с нет текста: без звука не поймут, о чём ролик');
    }
    const covered = texts.filter((seen) => seen.place === 'bottom' || seen.right);
    for (const seen of covered.slice(0, 5)) {
      const where = seen.place === 'bottom' ? 'внизу, там подпись и имя автора' : 'справа, там кнопки';
      problems.push(`${clock(seen.at)}: текст «${seen.text.slice(0, 40)}» ${where}`);
    }
  }
  return problems;
}

/** The parts of a reel that Instagram draws over, roughly: the header, the caption and the buttons. */
const ZONES = [
  'drawbox=x=0:y=0:w=iw:h=ih*0.11:color=red@0.35:t=fill',
  'drawbox=x=0:y=ih*0.78:w=iw:h=ih*0.22:color=red@0.35:t=fill',
  'drawbox=x=iw*0.85:y=ih*0.45:w=iw*0.15:h=ih*0.33:color=red@0.35:t=fill',
];

export const RetentionNode = defineNode({
  id: 'reels.retention',
  runtime: 'remote',
  meta: {
    title: 'Retention Check',
    category: 'reels',
    icon: 'material-symbols:fact-check-outline-rounded',
    description: 'Ищет, где зритель может пролистнуть: тишина, застывший кадр, паузы, длинные куски. Виральность не предсказывает',
  },
  inputs: { video: Port.video({ label: 'Video' }) },
  outputs: {
    report: Port.string({ label: 'Report' }),
    problems: Port.number({ label: 'Problems' }),
    zones: Port.video({ label: 'Safe zones' }),
  },
  params: {
    account: Param.account({ provider: 'gemini', optional: true }),
    model: visionModel,
  },
  async processing({ inputs, params, ctx }) {
    const video: MediaFile = inputs.video;
    const duration = video.info.duration ?? 0;
    const width = video.info.width ?? 1080;
    const height = video.info.height ?? 1920;
    const levels = video.info.hasAudio ? await loudness(ctx, video) : null;
    const changes = await frameChanges(ctx, video, [15, 45]);
    // The first seconds are looked at closely, the rest every few seconds.
    const times = spread([0.3, 1.2, ...shotCuts(changes).map((cut) => cut + 0.4), ...Array.from({ length: 30 }, (_, i) => 3 + i * 3)]
      .filter((time) => time < duration - 0.1).sort((a, b) => a - b), 16);
    const texts = params.account
      ? await readScreenText(ctx, video, { account: params.account, model: params.model }, times)
      : null;
    const problems = judge({ duration, width, height, levels, changes, texts });

    const zones = ctx.tempFile('.mp4');
    const scaled = Math.min(540, even(width));
    await ctx
      .ffmpeg()
      .input(video.path)
      .videoFilter(`scale=${scaled}:-2`, ...ZONES, 'format=yuv420p')
      .output(zones)
      .run({ progress: [55, 100] });

    const note = params.account ? '' : '\n\nТекст на экране не проверялся: для этого нужен аккаунт Gemini.';
    const report = problems.length
      ? problems.map((problem, i) => `${i + 1}. ${problem}`).join('\n')
      : 'Явных дыр не нашлось.';
    return { report: report + note, problems: problems.length, zones };
  },
});
