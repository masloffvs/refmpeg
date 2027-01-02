import { describe, expect, test } from 'bun:test';
import { denoiseGraph, findPause } from '../src/audio/denoise.ts';
import { EQ_FREQUENCIES, EQ_LIMIT, EQ_PRESETS, EqualizerNode, equalizerFilters, equalizerResponse } from '../src/audio/equalizer.ts';
import { AudioTrimNode, trimFilters } from '../src/audio/trim.ts';

const flat = EQ_FREQUENCIES.map(() => 0);
const only = (band: number, gain: number) => flat.map((_, i) => (i === band ? gain : 0));

describe('equalizer', () => {
  test('only the bands that were moved become filters', () => {
    expect(equalizerFilters(flat, 0).join()).not.toContain('equalizer');
    const chain = equalizerFilters(only(5, 12), -3).join();
    expect(chain).toContain('equalizer=f=1000:t=q:w=1.41:g=12');
    expect(chain.match(/equalizer=/g)).toHaveLength(1);
    expect(chain).toContain('volume=-3dB');
  });

  // The same numbers FFmpeg gives for a tone through the filter.
  test('the curve is full at its band and fades away from it', () => {
    expect(equalizerResponse(only(5, 12), 1000)).toBeCloseTo(12, 5);
    expect(equalizerResponse(only(5, 12), 1414)).toBeCloseTo(6, 1);
    expect(equalizerResponse(only(5, 12), 4000)).toBeCloseTo(0.52, 1);
    expect(equalizerResponse(flat, 300)).toBe(0);
  });

  test('a preset fits the sliders', () => {
    for (const { gains } of EQ_PRESETS) {
      expect(EqualizerNode.paramsSchema.safeParse({ bands: gains }).success).toBe(true);
    }
    expect(EqualizerNode.paramsSchema.safeParse({ bands: [0, 0] }).success).toBe(false);
    expect(EqualizerNode.paramsSchema.safeParse({ bands: only(0, EQ_LIMIT + 1) }).success).toBe(false);
  });
});

describe('noise reduction', () => {
  const report = (...levels: (number | string)[]) =>
    levels.map((level, i) => `frame:${i}    pts:${i * 4000}    pts_time:${i / 2}\nlavfi.astats.Overall.RMS_level=${level}\n`).join('');

  test('learns from the quietest whole window, but not from silence', () => {
    expect(findPause(report(-18, -55, '-inf', -120, -61, -20), 3)).toEqual({ start: 2, level: -61 });
    // The window cut short by the end of the track does not count.
    expect(findPause(report(-18, -40, -70), 1.2)).toEqual({ start: 0.5, level: -40 });
  });

  test('a track without pauses teaches nothing', () => {
    expect(findPause(report(-14, -18, -16), 2)).toBeNull();
    expect(findPause('', 2)).toBeNull();
    expect(denoiseGraph(null, 24, false).join()).toContain('tn=1');
  });

  test('the pause goes in front, and is cut off together with the delay of the filter', () => {
    const graph = denoiseGraph({ start: 2, level: -61 }, 24, true).join(';');
    expect(graph).toContain('highpass=f=80');
    expect(graph).toContain('atrim=start=2:end=2.5');
    expect(graph).toContain('nf=-55.0');
    expect(graph).toContain('atrim=start_sample=25200');
  });
});

describe('trim audio', () => {
  test('the fade out ends with the piece', () => {
    expect(trimFilters(1, 3, 2, 0, 0.5)).toContain('afade=t=out:st=1.500:d=0.5');
    expect(trimFilters(1, 0, 4, 0, 0)).toEqual(['atrim=start=1', 'asetpts=PTS-STARTPTS']);
  });

  test('the end comes after the start, or is left out', () => {
    const check = (start: number, end: number) => AudioTrimNode.validate({ start, end, fadeIn: 0, fadeOut: 0 });
    expect(check(5, 2)).not.toBeNull();
    expect(check(5, 0)).toBeNull();
  });
});
