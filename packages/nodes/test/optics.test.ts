import { describe, expect, test } from 'bun:test';
import { inside, lensGraph, radial } from '../src/optics/graph.ts';
import { LensNode } from '../src/optics/index.ts';
import { NEUTRAL, PRESETS, scaled } from '../src/optics/profile.ts';

const graph = (changes: Partial<typeof NEUTRAL>, width = 1280, height = 720) =>
  lensGraph({ ...NEUTRAL, ...changes }, width, height, 25).join(';');
const lens = async (params: Record<string, unknown>) => {
  const outputs = await LensNode.processing({ inputs: {}, params: LensNode.paramsSchema.parse(params), ctx: {} as never });
  return JSON.parse((outputs as { lens: string }).lens);
};

describe('optics', () => {
  test('a barrel is cut back to where the picture still is', () => {
    for (const distortion of [1, 30, 65, 100]) {
      const { k1, k2 } = radial(distortion);
      const c = inside(distortion);
      expect(c * (1 + k1 * c ** 2 + k2 * c ** 4)).toBeCloseTo(1, 6);
    }
    expect(inside(0)).toBe(1);
    expect(inside(-30)).toBe(1);
  });

  test('a neutral lens does nothing, each effect adds only its own filters', () => {
    expect(graph({})).not.toMatch(/lenscorrection|vignette|gblur|noise|mergeplanes|drawbox|unsharp/);
    expect(graph({ distortion: 40 })).toContain('lenscorrection');
    expect(graph({ fringe: 30 })).toContain('extractplanes=r+g+b[r0][g0][b0]');
    expect(graph({ softness: 30 })).toContain('maskedmerge');
    expect(graph({ grain: 30 })).toContain('noise');
  });

  test('cinema bars go on wide pictures only', () => {
    expect(graph({ bars: true })).toContain('drawbox');
    expect(graph({ bars: true }, 720, 1280)).not.toContain('drawbox');
  });

  test('strength runs from nothing to the lens as it is', () => {
    const [, gopro] = PRESETS.gopro;
    expect(scaled(gopro, 100)).toEqual(gopro);
    expect(scaled(gopro, 0)).toEqual(NEUTRAL);
    expect(scaled(gopro, 50).saturation).toBe(100 + (gopro.saturation - 100) / 2);
  });

  test('a lens is a preset with what was typed over it', async () => {
    expect(await lens({ base: 'gopro' })).toEqual(PRESETS.gopro[1]);
    expect(await lens({ base: 'gopro', distortion: 0, grain: 90 })).toEqual({ ...PRESETS.gopro[1], distortion: 0, grain: 90 });
  });
});
