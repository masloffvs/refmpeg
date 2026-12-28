/**
 * The shape of somebody else's reel, to be filled with one's own clips: how long the shots are,
 * where the camera comes closer and where words stand. Only the rhythm is taken, never a frame.
 */
import { defineNode, inList, NodeError, Param, Port, type MediaFile } from '@remppeg/node-sdk';
import { z } from 'zod';
import { frameChanges, shotCuts } from '../analysis/changes.ts';
import { readScreenText, spread, visionModel, type Seen } from '../analysis/screen-text.ts';
import { pulse, shots } from '../editing/beat-cut.ts';
import { beats } from '../editing/beats.ts';
import { join, piece } from '../editing/pieces.ts';
import { fitParam } from '../editing/montage.ts';
import { even } from '../filters.ts';
import { faceAt } from './zoom-nodes.ts';
import { zoomFilter, type Moment, type Tracks } from './zoom.ts';

const MAX_REFERENCE = 90;
const MAX_SHOTS = 60;

export const recipeSchema = z.object({
  duration: z.number(),
  shots: z.array(z.object({
    length: z.number(),
    /** A lunge inside the shot. */
    zoom: z.object({ at: z.number(), amount: z.number() }).nullable(),
    /** A shot that is closer than the one before it, by this factor; 1 is not. */
    close: z.number(),
  })).min(1).max(MAX_SHOTS),
  texts: z.array(z.object({ from: z.number(), to: z.number(), place: z.enum(['top', 'middle', 'bottom']) })),
  bpm: z.number().nullable(),
  /** How many of the cuts fall on a beat of the reference's sound. */
  onBeat: z.number(),
});
export type Recipe = z.infer<typeof recipeSchema>;

const median = (values: readonly number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;
const round = (value: number) => Number(value.toFixed(2));

/**
 * What the camera did, told by the size of the face: growing within a shot is a zoom, and a face
 * that is bigger right after a cut is a closer shot.
 */
export function zoomsOf(tracks: Tracks, edges: readonly number[]): { zoom: Recipe['shots'][number]['zoom']; close: number }[] {
  const faces = tracks.frames.map((frame) => ({
    at: frame.t,
    size: Math.max(0, ...frame.objects.map((object) => object.box[3])),
  }));
  let scale = 1;
  let previous = 0;
  return edges.slice(1).map((to, i) => {
    const from = edges[i]!;
    // The frames right at a cut may still show the shot before.
    const seen = faces.filter((face) => face.at >= from + 0.05 && face.at < to - 0.05 && face.size > 0);
    if (seen.length < 4) {
      [scale, previous] = [1, 0];
      return { zoom: null, close: 1 };
    }
    const base = median(seen.slice(0, 5).map((face) => face.size));
    const jump = previous > 0 ? base / previous : 1;
    // Far bigger or smaller than that is another scene, not the same person up close.
    if (jump >= 1.15 && jump <= 2) scale *= jump;
    else if (jump < 0.87 || jump > 2) scale = 1;

    // Grown, and still grown a few frames later: not a head that nodded.
    const grown = seen.findIndex((_, j) => j > 0 && seen.slice(j, j + 3).every((other) => other.size >= base * 1.15));
    let zoom: Recipe['shots'][number]['zoom'] = null;
    if (grown > 0) {
      let start = grown;
      while (start > 0 && seen[start - 1]!.size > base * 1.04) start--;
      const most = Math.max(...seen.slice(grown).map((face) => face.size));
      zoom = { at: round(Math.max(0, seen[Math.max(0, start - 1)]!.at - from)), amount: round(Math.min(1, most / base - 1)) };
    }
    previous = median(seen.slice(-5).map((face) => face.size));
    return { zoom, close: round(Math.min(2, scale)) };
  });
}

/** Stretches of shots under which the same words stand. */
export function textSlots(seen: readonly Seen[], edges: readonly number[]): Recipe['texts'] {
  const slots: (Recipe['texts'][number] & { text: string })[] = [];
  for (const one of seen) {
    const shot = edges.findIndex((edge) => edge > one.at) - 1;
    if (shot < 0) continue;
    const [from, to] = [edges[shot]!, edges[shot + 1]!];
    const last = slots.at(-1);
    if (last && last.text === one.text && from <= last.to + 0.05) last.to = round(Math.max(last.to, to));
    else if (!last || from >= last.to - 0.05) slots.push({ from: round(from), to: round(to), place: one.place, text: one.text });
  }
  return slots.map(({ text: _, ...slot }) => slot);
}

/** Moves each cut to a beat of the new music that is close by, keeping every shot long enough to see. */
export function onBeats(cuts: readonly number[], times: readonly number[], end: number, reach = 0.25): number[] {
  const moved: number[] = [];
  for (const [i, cut] of cuts.entries()) {
    const near = times.reduce<number | null>((best, time) =>
      Math.abs(time - cut) <= reach && (best === null || Math.abs(time - cut) < Math.abs(best - cut)) ? time : best, null);
    const after = moved.at(-1) ?? 0;
    const before = cuts[i + 1] ?? end;
    moved.push(near !== null && near - after >= 0.2 && before - near >= 0.2 ? near : cut);
  }
  return moved;
}

/** The camera moves of a recipe as moments on a film whose shots start and end at `edges`. */
export function recipeMoments(recipe: Recipe, edges: readonly number[]): Moment[] {
  return recipe.shots.flatMap((shot, i) => {
    const [from, to] = [edges[i]!, edges[i + 1]!];
    const moments: Moment[] = [];
    const closer = shot.close > 1.05 ? shot.close - 1 : 0;
    const zoomAt = shot.zoom ? from + Math.min(shot.zoom.at, Math.max(0, to - from - 0.3)) : to;
    if (closer > 0 && zoomAt - from > 0.01) {
      moments.push({ at: from, rise: 0, hold: zoomAt - from, fall: 0, face: null, amount: closer });
    }
    if (shot.zoom) {
      const rise = Math.min(0.2, to - zoomAt);
      moments.push({ at: zoomAt, rise, hold: to - zoomAt - rise, fall: 0, face: null, amount: (1 + closer) * (1 + shot.zoom.amount) - 1 });
    }
    return moments;
  });
}

export function describeRecipe(recipe: Recipe): string {
  const cuts = recipe.shots.length - 1;
  const zooms = recipe.shots.filter((shot) => shot.zoom).length;
  const closer = recipe.shots.filter((shot) => shot.close > 1.05).length;
  return [
    `${recipe.duration.toFixed(1)} с, склеек: ${cuts}, средний план ${(recipe.duration / recipe.shots.length).toFixed(1)} с`,
    recipe.bpm ? `Темп ${Math.round(recipe.bpm)} BPM, на долях ${recipe.onBeat} из ${cuts}` : 'Ровного ритма в звуке нет',
    `Наездов: ${zooms}, крупных планов после склейки: ${closer}`,
    `Мест с текстом: ${recipe.texts.length}`,
    `Планы, с: ${recipe.shots.map((shot) => shot.length.toFixed(1)).join(' · ')}`,
  ].join('\n');
}

/** Titles of a few words each, at the places the reference had them. */
export function titlesAss(titles: readonly { from: number; to: number; place: string; text: string }[], width: number, height: number): string {
  const size = Math.round(Math.min(width, height) * 0.075);
  const time = (seconds: number) => {
    const total = Math.round(seconds * 100);
    const two = (value: number) => String(Math.floor(value)).padStart(2, '0');
    return `${Math.floor(total / 360_000)}:${two((total / 6000) % 60)}:${two((total / 100) % 60)}.${two(total % 100)}`;
  };
  // Clear of the header and of the caption that Instagram draws.
  const spot = { top: [8, 0.14], middle: [5, 0], bottom: [2, 0.24] } as Record<string, [number, number]>;
  return [
    '[Script Info]', 'ScriptType: v4.00+', `PlayResX: ${width}`, `PlayResY: ${height}`, 'WrapStyle: 0', 'ScaledBorderAndShadow: yes', '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, OutlineColour, BackColour, Bold, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: Title,Inter,${size},&HFFFFFF&,&H101010&,&H80000000&,-1,1,${Math.max(2, Math.round(size * 0.09))},2,5,${Math.round(width * 0.08)},${Math.round(width * 0.08)},0,1`,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    ...titles.map(({ from, to, place, text }) => {
      const [alignment, margin] = spot[place] ?? spot.middle!;
      // Braces and backslashes would be read as commands.
      const shown = text.replace(/[{}\\]/g, '');
      return `Dialogue: 0,${time(from)},${time(to)},Title,,0,0,${Math.round(height * margin)},,{\\an${alignment}\\fad(80,0)}${shown}`;
    }),
    '',
  ].join('\n');
}

export const FormatNode = defineNode({
  id: 'reels.format',
  runtime: 'remote',
  meta: {
    title: 'Repeat Format',
    category: 'reels',
    icon: 'material-symbols:content-copy-outline-rounded',
    description: 'Снимает с чужого рилса ритм монтажа (склейки, наезды, места текста) и собирает по нему ваши клипы',
  },
  inputs: {
    reference: Port.video({ label: 'Reference' }),
    music: Port.audio({ label: 'Music (optional)', optional: true }),
    ...Port.list('video', 'clip', { label: 'Clip', max: 20 }),
  },
  outputs: {
    video: Port.video({ label: 'Result', optional: true }),
    summary: Port.string({ label: 'Format' }),
    recipe: Port.string({ label: 'Recipe' }),
  },
  params: {
    account: Param.account({ provider: 'gemini', optional: true }),
    model: visionModel,
    texts: Param.text({
      label: 'Your texts', default: '', multiline: true, maxLength: 2000,
      description: 'Строка на каждое место с текстом. Без аккаунта Gemini — по строке на план',
    }),
    zooms: Param.boolean({ label: 'Repeat camera zooms', default: true }),
    fit: fitParam,
  },
  async processing({ inputs, params, ctx }) {
    const reference: MediaFile = inputs.reference;
    const duration = reference.info.duration ?? 0;
    if (duration > MAX_REFERENCE + 0.5) throw new NodeError(`Референс длиннее ${MAX_REFERENCE} с: это уже не рилс`);
    const changes = await frameChanges(ctx, reference, [0, 8]);
    const edges = [0, ...shotCuts(changes, 10, 0.25).filter((cut) => cut < duration - 0.2), duration];
    if (edges.length - 1 > MAX_SHOTS) throw new NodeError(`В референсе больше ${MAX_SHOTS} планов`);

    let moves = edges.slice(1).map(() => ({ zoom: null as Recipe['shots'][number]['zoom'], close: 1 }));
    if (params.zooms) {
      const out = await ctx.ml({ task: 'track', inputs: { video: reference }, options: { target: 'face', effect: 'none' } });
      moves = zoomsOf(JSON.parse(await ctx.readText(out.data!)) as Tracks, edges);
    }
    const own = reference.info.hasAudio ? beats(await pulse(ctx, reference, [20, 24])) : null;
    let texts: Recipe['texts'] = [];
    if (params.account) {
      const middles = edges.slice(1).map((to, i) => (edges[i]! + to) / 2);
      texts = textSlots(await readScreenText(ctx, reference, { account: params.account, model: params.model }, spread(middles, 20)), edges);
    }
    const recipe: Recipe = {
      duration: round(duration),
      shots: edges.slice(1).map((to, i) => ({ length: round(to - edges[i]!), ...moves[i]! })),
      texts,
      bpm: own ? Number((60 / own.period).toFixed(1)) : null,
      onBeat: own ? edges.slice(1, -1).filter((cut) => own.times.some((time) => Math.abs(time - cut) <= 0.12)).length : 0,
    };
    const described = { summary: describeRecipe(recipe), recipe: JSON.stringify(recipe) };

    const clips = inList<MediaFile>(inputs as never, 'clip');
    if (clips.length === 0) {
      return { video: undefined, ...described, summary: `${described.summary}\n\nПодключите свои клипы, и ролик соберётся по этому формату.` };
    }

    const [width, height] = [even(reference.info.width ?? 1080), even(reference.info.height ?? 1920)];
    const fps = Math.min(60, reference.info.fps ?? 30);
    let cuts = edges.slice(1, -1);
    if (inputs.music) {
      const fresh = beats(await pulse(ctx, inputs.music, [24, 28]));
      if (fresh) cuts = onBeats(cuts, fresh.times, duration);
    }
    const list = shots(cuts, 1, duration, fps, clips.map((clip) => clip.info.duration ?? 0));
    // `shots` drops a cut at the very edge; the recipe's moves then have one shot more than the film.
    const starts = list.reduce<number[]>((all, shot) => [...all, all.at(-1)! + shot.frames / fps], [0]);
    const files: string[] = [];
    for (const [i, shot] of list.entries()) {
      files.push(await piece(ctx, clips[shot.clip]!, {
        width, height, fps, fit: params.fit, from: shot.from, frames: shot.frames,
        progress: [28 + (42 * i) / list.length, 28 + (42 * (i + 1)) / list.length],
      }));
    }
    const total = starts.at(-1)!;
    let video = await join(
      ctx, files, total,
      inputs.music ? { file: inputs.music, from: 0, gain: 0, keep: false, duck: false } : null,
      [70, 75],
    );

    const filters: string[] = [];
    const moments = recipeMoments({ ...recipe, shots: recipe.shots.slice(0, list.length) }, starts);
    if (moments.length > 0) {
      // One look at the user's own film to find the face the camera should go to.
      const made: MediaFile = { ...clips[0]!, path: video, info: { ...clips[0]!.info, width, height, fps, duration: total } };
      const face = await faceAt(ctx, made, { at: moments[0]!.at, rise: 0.4 }, [75, 80]);
      filters.push(zoomFilter(moments.map((moment) => ({ ...moment, face })), { width, height, fps, amount: 0.3, easing: 'out' }), 'setsar=1');
    }
    const lines = params.texts.split('\n').map((line) => line.trim()).filter(Boolean);
    const slots = recipe.texts.length > 0
      ? recipe.texts
      : starts.slice(1).map((to, i) => ({ from: starts[i]!, to, place: i === 0 ? 'top' as const : 'middle' as const }));
    const titles = slots.slice(0, lines.length).map((slot, i) => ({ ...slot, text: lines[i]! }));
    if (titles.length > 0) filters.push(`ass=${await ctx.writeText('.ass', titlesAss(titles, width, height))}`);

    if (filters.length > 0) {
      // Dozens of camera moves make a filter longer than one argument of a command may be: it goes into a file.
      const script = await ctx.writeText('.txt', filters.join(','));
      const dressed = ctx.tempFile('.mp4');
      await ctx.ffmpeg().input(video).outputOptions('-/filter:v', script).expectDuration(total).output(dressed, { audio: 'copy' }).run({ progress: [80, 100] });
      video = dressed;
    }
    return { video, ...described };
  },
});
