import { describe, expect, test } from 'bun:test';
import { markChains } from '../src/composite/mark.ts';
import { pointZoomFilter, zoomLevel, type PointZoom } from '../src/editing/point-zoom.ts';

/** Runs one of ffmpeg's expressions in JavaScript. */
function run(expression: string, vars: Record<string, number>): number {
  const helpers = {
    lt: (a: number, b: number) => Number(a < b),
    clip: (x: number, a: number, b: number) => Math.min(b, Math.max(a, x)),
    pow: Math.pow, sin: Math.sin, cos: Math.cos, exp: Math.exp, min: Math.min, max: Math.max, PI: Math.PI,
  };
  const all = { ...helpers, ...vars };
  return new Function(...Object.keys(all), `return ${expression}`)(...Object.values(all));
}

const zoom: PointZoom = { width: 1000, height: 2000, fps: 30, x: 80, y: 30, amount: 1, direction: 'in', easing: 'linear', from: 1, length: 4, after: 'hold' };
const level = (over: Partial<PointZoom>, t: number) => run(zoomLevel({ ...zoom, ...over }), { on: t * 30 });

describe('point zoom', () => {
  test('grows over its time and then does what it was told', () => {
    expect(level({}, 0)).toBeCloseTo(1);
    expect(level({}, 3)).toBeCloseTo(1.5);
    expect(level({}, 9)).toBeCloseTo(2);
    expect(level({ after: 'cut' }, 9)).toBeCloseTo(1);
    expect(level({ after: 'back' }, 5)).toBeCloseTo(2);
    expect(level({ after: 'back' }, 9)).toBeCloseTo(1);
    expect(level({ direction: 'out' }, 0)).toBeCloseTo(2);
    expect(level({ direction: 'out' }, 9)).toBeCloseTo(1);
  });

  /** The window on the frame at time `t`: its left, top, right and bottom. */
  const window = (over: Partial<PointZoom>, t: number) => {
    const filter = pointZoomFilter({ ...zoom, ...over });
    const corner = (name: string) => run(new RegExp(`${name}='([^']+)'`).exec(filter)![1]!, { on: t * 30, W: 1000, H: 2000 });
    return [corner('x0'), corner('y0'), corner('x3'), corner('y3')] as const;
  };

  test('ends with the spot in the middle and never looks past the frame', () => {
    const [left, top, right, bottom] = window({}, 9);
    expect((left + right) / 2).toBeCloseTo(750, 0);
    expect((top + bottom) / 2).toBeCloseTo(600, 0);
    // A spot in the corner cannot be in the middle: the window stops at the edges.
    for (const [x, y] of [[0, 0], [100, 100], [80, 30]] as const) {
      for (let t = 0; t <= 6; t += 0.25) {
        const [l, t0, r, b] = window({ x, y }, t);
        expect(Math.min(l, t0)).toBeGreaterThanOrEqual(0);
        expect(r).toBeLessThanOrEqual(1000.001);
        expect(b).toBeLessThanOrEqual(2000.001);
      }
    }
  });
});

describe('marks over a video', () => {
  const video = { kind: 'video', path: 'v', hash: 'v', info: { duration: 5, hasAudio: true } } as never;

  test('the drawing starts when told and its sounds are heard where they belong', () => {
    const chains = markChains(video, 1.5, 4, [{ source: 'x', at: 1.5 }, { source: 'y', at: 2 }]);
    expect(chains[0]).toContain('setpts=PTS-STARTPTS+1.500/TB');
    expect(chains[1]).toContain("enable='between(t,1.500,4.000)'");
    expect(chains.join(';')).toContain('[2:a]');
    expect(chains.join(';')).toContain('adelay=2000:all=1[s1]');
    expect(chains.at(-1)).toContain('amix=inputs=3:duration=first');
  });

  test('a silent mark leaves the sound alone', () => {
    expect(markChains(video, 0, 5, [])).toHaveLength(2);
  });
});
