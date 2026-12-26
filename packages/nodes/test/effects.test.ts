import { describe, expect, test } from 'bun:test';
import { CutNode, cutFilters, randomStart, speedFilters, stereoGraph, voiceGraph } from '../src/audio/effects.ts';

describe('sound effects', () => {
  test('a random start stays away from the end by the margin', () => {
    for (const margin of [0, 25, 60, 99]) {
      for (let take = 1; take <= 500; take++) {
        const start = randomStart(200, margin, take);
        expect(start).toBeGreaterThanOrEqual(0);
        expect(start).toBeLessThanOrEqual(200 * (1 - margin / 100));
      }
    }
  });

  test('takes spread over the whole allowed part and can be repeated', () => {
    const starts = Array.from({ length: 200 }, (_, take) => randomStart(100, 30, take + 1));
    expect(Math.min(...starts)).toBeLessThan(10);
    expect(Math.max(...starts)).toBeGreaterThan(60);
    expect(randomStart(100, 30, 7)).toBe(randomStart(100, 30, 7));
    expect(randomStart(100, 30, 7)).not.toBe(randomStart(101, 30, 7));
  });

  test('speed keeps the pitch or changes it like a tape', () => {
    expect(speedFilters(1.5, true).join()).toContain('rubberband=tempo=1.5');
    expect(speedFilters(1.5, false).join()).toContain('asetrate=72000');
  });

  test('a steeper cut is more of the same filter', () => {
    expect(cutFilters(null, 3000, 48).filter((f) => f === 'lowpass=f=3000')).toHaveLength(4);
    expect(cutFilters(200, null, 12)).toEqual(['aresample=48000', 'highpass=f=200']);
  });

  test('cut frequencies must leave something between the two cuts', () => {
    const params = (above: number | null, below: number | null) => CutNode.validate({ above, below, slope: '24' });
    expect(params(1000, 2000)).not.toBeNull();
    expect(params(2000, 1000)).toBeNull();
    expect(params(null, 1000)).toBeNull();
  });

  test('a part of the clean sound is mixed back only below full amount', () => {
    expect(voiceGraph('telephone', 100)).toHaveLength(1);
    expect(voiceGraph('telephone', 40).join()).toContain("weights='0.60000 0.40000'");
  });

  test('stereo adds to one side what it takes from the other', () => {
    expect(stereoGraph(50, 14).join()).toContain('c0=c0+0.40000*c1|c1=c0-0.40000*c1');
  });
});
