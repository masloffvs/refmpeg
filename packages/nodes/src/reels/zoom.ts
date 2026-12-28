/** A lunge of the camera towards a face: the curves it can move by and the filter that moves it. */
import { sum } from '../editing/jump-cut.ts';

/** From 0 to 1 as `u` goes from 0 to 1, written in ffmpeg's expressions. */
export const EASINGS = {
  cut: { label: 'Сразу (склейкой)', curve: (_: string) => '1' },
  linear: { label: 'Ровно', curve: (u: string) => u },
  in: { label: 'С разгоном', curve: (u: string) => `pow(${u},3)` },
  out: { label: 'С торможением', curve: (u: string) => `1-pow(1-${u},3)` },
  smooth: { label: 'Плавно с двух сторон', curve: (u: string) => `${u}*${u}*(3-2*${u})` },
  expo: { label: 'Рывок', curve: (u: string) => `if(lt(${u},1),1-pow(2,-10*${u}),1)` },
  back: { label: 'С перелётом', curve: (u: string) => `1+2.70158*pow(${u}-1,3)+1.70158*pow(${u}-1,2)` },
  elastic: { label: 'Пружина', curve: (u: string) => `if(lt(${u},1),pow(2,-10*${u})*sin((10*${u}-0.75)*2*PI/3)+1,1)` },
  bounce: {
    label: 'Отскок',
    curve: (u: string) =>
      `if(lt(${u},1/2.75),7.5625*${u}*${u},if(lt(${u},2/2.75),7.5625*pow(${u}-1.5/2.75,2)+0.75,`
      + `if(lt(${u},2.5/2.75),7.5625*pow(${u}-2.25/2.75,2)+0.9375,7.5625*pow(${u}-2.625/2.75,2)+0.984375)))`,
  },
} as const;
export type Easing = keyof typeof EASINGS;

export interface Moment {
  at: number;
  /** Seconds the camera takes to come close, stays there, and takes to go back. */
  rise: number;
  hold: number;
  fall: number;
  /** The face to come close to, in pixels of the frame; null is the middle, a little above centre. */
  face: { x: number; y: number } | null;
  /** How much closer this one comes, when not as much as the others. */
  amount?: number;
}

export const endOf = (moment: Moment) => moment.at + moment.rise + moment.hold + moment.fall;

/** Moments in order, without those that would start before the one before is over. */
export function apart<T extends { at: number; rise: number; hold: number; fall: number }>(moments: readonly T[]): T[] {
  const kept: T[] = [];
  for (const moment of [...moments].sort((a, b) => a.at - b.at)) {
    const last = kept.at(-1);
    if (!last || moment.at >= last.at + last.rise + last.hold + last.fall + 0.3) kept.push(moment);
  }
  return kept;
}

/**
 * A `perspective` filter that shows a smaller window of the frame, which moves between pixels and
 * so does not tremble the way a crop does. `amount` is how much closer: 0.3 is 30%.
 */
export function zoomFilter(
  moments: readonly Moment[],
  { width, height, fps, amount, easing }: { width: number; height: number; fps: number; amount: number; easing: Easing },
): string {
  const t = `(on/${fps})`;
  const clipped = (from: number, length: number) => `clip((${t}-${from.toFixed(3)})/${length.toFixed(3)},0,1)`;
  const envelope = (m: Moment) => {
    const rise = m.rise > 0 ? EASINGS[easing].curve(clipped(m.at, m.rise)) : '1';
    const down = m.fall > 0 ? `1-${EASINGS.smooth.curve(clipped(m.at + m.rise + m.hold, m.fall))}` : '1';
    return `between(${t},${m.at.toFixed(3)},${(endOf(m) - 0.001).toFixed(3)})*if(lt(${t},${(m.at + m.rise).toFixed(3)}),`
      + `${rise},if(lt(${t},${(m.at + m.rise + m.hold).toFixed(3)}),1,${down}))`;
  };
  const zoom = `(1+max(0,${sum(moments.map((m) => `${(m.amount ?? amount).toFixed(3)}*${envelope(m)}`))}))`;
  // Which face the camera looks at changes only between moments, when it shows the whole frame.
  const aim = (middle: number, of: (face: { x: number; y: number }) => number) =>
    sum([
      middle.toFixed(1),
      ...moments.flatMap((m) => (m.face ? [`between(${t},${m.at.toFixed(3)},${(endOf(m) - 0.001).toFixed(3)})*${(of(m.face) - middle).toFixed(1)}`] : [])),
    ]);
  const left = `clip(${aim(width / 2, (face) => face.x)}-${width}/${zoom}/2,0,${width}-${width}/${zoom})`;
  // A face belongs above the middle of the frame.
  const top = `clip(${aim(height * 0.42, (face) => face.y)}-0.42*${height}/${zoom},0,${height}-${height}/${zoom})`;
  const right = `${left}+${width}/${zoom}`;
  const bottom = `${top}+${height}/${zoom}`;
  const corners = [left, top, right, top, left, bottom, right, bottom];
  const names = ['x0', 'y0', 'x1', 'y1', 'x2', 'y2', 'x3', 'y3'];
  return `perspective=${names.map((name, i) => `${name}='${corners[i]}'`).join(':')}:sense=source:eval=frame:interpolation=cubic`;
}

export interface Tracks {
  width: number;
  height: number;
  frames: { t: number; objects: { box: [number, number, number, number] }[] }[];
}

/** Where the biggest face sits most of the time, as shares of the frame; null when it is seldom seen. */
export function faceOf(tracks: Tracks): { x: number; y: number } | null {
  const seen = tracks.frames.flatMap((frame) => {
    const biggest = [...frame.objects].sort((a, b) => b.box[2] * b.box[3] - a.box[2] * a.box[3])[0];
    if (!biggest) return [];
    const [x, y, w, h] = biggest.box;
    return [{ x: (x + w / 2) / tracks.width, y: (y + h / 2) / tracks.height }];
  });
  if (seen.length === 0 || seen.length < tracks.frames.length * 0.3) return null;
  const median = (values: number[]) => values.sort((a, b) => a - b)[Math.floor(values.length / 2)]!;
  return { x: median(seen.map((face) => face.x)), y: median(seen.map((face) => face.y)) };
}
