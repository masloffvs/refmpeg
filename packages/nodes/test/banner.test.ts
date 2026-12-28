import { describe, expect, test } from 'bun:test';
import { bannerChains, bannerInput, type Banner } from '../src/composite/banner.ts';
import { envelope, pulseFilter, type Shape } from '../src/composite/beat-zoom.ts';

/** Runs one of ffmpeg's expressions in JavaScript. */
function run(expression: string, vars: Record<string, number>): number {
  const helpers = {
    iff: (c: boolean, a: number, b: number) => (c ? a : b),
    lt: (a: number, b: number) => a < b,
    between: (x: number, a: number, b: number) => Number(x >= a && x <= b),
    clip: (x: number, a: number, b: number) => Math.min(b, Math.max(a, x)),
    pow: Math.pow, sin: Math.sin, cos: Math.cos, exp: Math.exp, min: Math.min, max: Math.max, PI: Math.PI,
  };
  const all = { ...helpers, ...vars };
  return new Function(...Object.keys(all), `return ${expression.replaceAll('if(', 'iff(')}`)(...Object.values(all));
}

describe('ad banner', () => {
  const banner: Banner = { position: 'bottom', animation: 'slide', idle: 'none', from: 1, to: 5, speed: 0.5, width: 900, margin: 200, fps: 30 };
  const place = (chains: string[]) => /y='([^']+)'/.exec(chains[1]!)![1]!;
  const at = (chains: string[], t: number) => run(place(chains), { t, H: 1920, h: 300 });

  test('comes from beyond its edge, rests, and goes back', () => {
    const chains = bannerChains(banner);
    expect(at(chains, 1)).toBeCloseTo(1920);
    expect(at(chains, 3)).toBeCloseTo(1920 - 300 - 200);
    expect(at(chains, 5)).toBeCloseTo(1920);
    const top = bannerChains({ ...banner, position: 'top' });
    expect(at(top, 1)).toBeCloseTo(-300);
    expect(at(top, 3)).toBeCloseTo(200);
  });

  test('pops by its size and fades by its transparency, staying in place', () => {
    const pop = bannerChains({ ...banner, animation: 'pop' });
    expect(pop[0]).toContain('eval=frame');
    expect(at(pop, 1)).toBeCloseTo(1420);
    const fade = bannerChains({ ...banner, animation: 'fade' });
    expect(fade[0]).toContain('fade=t=in:st=1.000:d=0.500:alpha=1');
    expect(fade[0]).toContain('fade=t=out:st=4.500');
  });

  test('a still is repeated, a clip loops, and VP9 keeps its transparency', () => {
    const file = (kind: 'image' | 'video', videoCodec: string, format = 'mov') =>
      ({ kind, path: 'x', hash: 'x', info: { format, videoCodec } }) as never;
    expect(bannerInput(file('image', 'png', 'png_pipe'), 60)).toEqual(['-framerate', '60', '-loop', '1']);
    expect(bannerInput(file('video', 'prores'), 30)).toEqual(['-stream_loop', '-1']);
    expect(bannerInput(file('video', 'vp9', 'webm'), 30)).toEqual(['-c:v', 'libvpx-vp9', '-stream_loop', '-1']);
    expect(bannerInput(file('video', 'gif', 'gif'), 30)).toEqual(['-ignore_loop', '0']);
  });
});

describe('beat zoom', () => {
  const hits = [1, 2, 3];
  const value = (shape: Shape, t: number) => run(envelope(hits, shape, 't', 4), { t });

  test('rests before the first hit and stays within its bounds', () => {
    for (const shape of ['punch', 'breathe', 'alternate'] as const) {
      expect(Math.abs(value(shape, 0.5))).toBe(0);
      for (let t = 0; t < 4; t += 0.01) {
        expect(value(shape, t)).toBeGreaterThanOrEqual(0);
        expect(value(shape, t)).toBeLessThanOrEqual(1);
      }
    }
    expect(envelope([], 'punch', 't', 4)).toBe('0');
  });

  test('each movement has its own way there and back', () => {
    expect(value('punch', 1.05)).toBeGreaterThan(0.8);
    expect(value('punch', 1.9)).toBeLessThan(0.05);
    expect(value('breathe', 1.5)).toBeCloseTo(1);
    expect(value('breathe', 2)).toBeCloseTo(0);
    // Closer on one hit and there it stays; back on the next.
    expect(value('alternate', 1.8)).toBeCloseTo(1);
    expect(value('alternate', 2.8)).toBeCloseTo(0);
  });

  test('the filter looks at the middle of the canvas', () => {
    const filter = pulseFilter(hits, 'punch', 0.25, 60, 4);
    expect(filter).toStartWith("perspective=x0='(W/2-W/2/(1+0.250*");
    expect(filter).toContain('(on/60)');
    expect(filter).toEndWith('sense=source:eval=frame:interpolation=cubic');
  });
});
