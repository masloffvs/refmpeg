/** Puts up to three sounds where they were placed around a listener. */
import { reverb, SPACES, type Space } from './space.ts';

/** `radius` is how many metres the edge of the scene is away. */
export const PLACES = {
  field: { label: 'Открытое поле', radius: 40, space: null },
  room: { label: 'Комната', radius: 5, space: SPACES.room },
  hall: { label: 'Зал', radius: 20, space: SPACES.hall },
  church: { label: 'Собор', radius: 30, space: SPACES.church },
  forest: { label: 'Лес', radius: 25, space: SPACES.forest },
} as const satisfies Record<string, { label: string; radius: number; space: Space | null }>;
export type Place = keyof typeof PLACES;

export interface Point {
  /** −1 is the left edge of the scene, 1 the right one. */
  x: number;
  /** 1 is far in front of the listener, −1 far behind. */
  y: number;
}

/** What the place of a source does to its sound on the way to the two ears. */
export function hearing({ x, y }: Point, radius: number) {
  const distance = Math.max(0.5, Math.hypot(x, y) * radius);
  const angle = x === 0 && y === 0 ? 0 : Math.atan2(x, y);
  // Even a sound right beside one ear is heard by the other.
  const lateral = Math.sin(angle) * 0.7;
  const pan = ((lateral + 1) * Math.PI) / 4;
  const far = Math.abs(lateral);
  const behind = Math.max(0, -Math.cos(angle));
  const further = 20 * Math.log10(Math.max(1, distance / 2));
  return {
    distance,
    left: Math.SQRT2 * Math.cos(pan),
    right: Math.SQRT2 * Math.sin(pan),
    /** The ear the head stands in the way of hears later, by up to 0.65 ms, and duller. */
    farEar: lateral > 0 ? ('left' as const) : ('right' as const),
    delay: Math.round(far * 0.00065 * 48000),
    shadow: -8 * far,
    behind: -6 * behind,
    /** Sound fades with distance; the echo of a place much less, which is how far it seems. */
    level: -0.8 * further,
    send: -0.25 * further,
    air: Math.round(Math.max(2500, 18000 / (1 + distance / 25))),
  };
}

const n = (value: number) => value.toFixed(3);
const STEREO = 'aformat=sample_fmts=fltp:channel_layouts=stereo';

/** From `[0:a]`, `[1:a]`, … to `[a]`: the sources at their points, in the given place. */
export function positionGraph(points: readonly Point[], place: Place, amount: number): string[] {
  const { radius, space } = PLACES[place];
  const echo = space && amount > 0 ? space : null;
  const chains: string[] = [];
  points.forEach((point, i) => {
    const heard = hearing(point, radius);
    const ear = (side: 'left' | 'right') => {
      const filters = [`volume=${n(heard[side])}`];
      if (side === heard.farEar && heard.delay > 0) filters.push(`adelay=${heard.delay}S`, `treble=g=${n(heard.shadow)}:f=3000`);
      return `[s${i}${side}]${filters.join(',')}[e${i}${side}]`;
    };
    const air = [`lowpass=f=${heard.air}`, ...(heard.behind < -0.05 ? [`treble=g=${n(heard.behind)}:f=5000`] : [])];
    chains.push(
      `[${i}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=mono,asplit=${echo ? 2 : 1}[m${i}]${echo ? `[w${i}]` : ''}`,
      `[m${i}]volume=${n(heard.level)}dB,${air.join(',')},asplit=2[s${i}left][s${i}right]`,
      ear('left'),
      ear('right'),
      `[e${i}left][e${i}right]amerge=inputs=2,${STEREO}[d${i}]`,
    );
    if (echo) chains.push(`[w${i}]volume=${n(heard.send)}dB[v${i}]`);
  });
  const mix = (names: string[], out: string, after: string) =>
    `${names.join('')}amix=inputs=${names.length}:duration=longest:normalize=0${after}[${out}]`;
  const dry = points.map((_, i) => `[d${i}]`);
  // Catches what a sum pushes over full scale.
  const limit = ',alimiter=limit=0.97:level=false:latency=true';
  if (!echo) return [...chains, mix(dry, 'a', limit)];
  const sends = points.map((_, i) => `[v${i}]`);
  return [
    ...chains,
    mix(sends, 'sum', `,pan=stereo|c0=c0|c1=c0,${STEREO}`),
    ...reverb(echo, 'sum', 'wet', echo.wet + 20 * Math.log10(amount / 100)),
    mix([...dry, '[wet]'], 'a', limit),
  ];
}
