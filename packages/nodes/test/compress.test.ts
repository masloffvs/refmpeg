import { describe, expect, test } from 'bun:test';
import { budget, sideFor } from '../src/output/compress.ts';

describe('compression', () => {
  test('sound and picture together stay under the size', () => {
    for (const [megabytes, seconds] of [[8, 60], [25, 600], [500, 30], [2, 90]] as const) {
      const { video, audio } = budget(megabytes, seconds, true);
      expect(((video + audio) * 1000 * seconds) / 8).toBeLessThan(megabytes * 1_000_000);
    }
    expect(budget(25, 60, false).audio).toBe(0);
  });

  test('a thin bitrate shrinks the picture, a rich one leaves it alone', () => {
    expect(sideFor(8000, 1920, 1080, 30)).toBe(1080);
    expect(sideFor(2000, 1920, 1080, 30)).toBe(720);
    expect(sideFor(1000, 1080, 1920, 30)).toBe(480);
    expect(sideFor(60, 1920, 1080, 30)).toBe(360);
    // Nothing is ever made bigger than it was.
    expect(sideFor(60, 320, 240, 30)).toBe(240);
  });
});
