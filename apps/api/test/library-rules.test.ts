import { describe, expect, test } from 'bun:test';
import { groupFiles, planAutoCleanup, selectForCleanup, type Judged } from '../src/library-rules.ts';

const file = (key: string, size = 10, disk: string | null = null, modified = 1) => ({ key, size, disk, modified });

describe('files of the library', () => {
  test('a file, its thumbnail and its proxy are one', () => {
    const groups = groupFiles([
      file('projects/p1/assets/a1/source.mov', 100),
      file('projects/p1/assets/a1/derived.thumb.webp', 2),
      file('projects/p1/assets/a1/derived.preview.mp4', 20, 'data1', 5),
      file('artifacts/ab/abc.mov', 50),
      file('artifacts/ab/abc.preview.mp4', 5),
      file('artifacts/ab/abc.thumb.webp', 1),
      file('artifacts/cd/cde.png', 7),
      file('remotion/abc.zip'),
    ]);
    expect(groups.map((group) => [group.id, group.size, group.main?.key, group.thumb?.key])).toEqual([
      ['upload:a1', 122, 'projects/p1/assets/a1/source.mov', 'projects/p1/assets/a1/derived.thumb.webp'],
      ['render:abc', 56, 'artifacts/ab/abc.mov', 'artifacts/ab/abc.thumb.webp'],
      ['render:cde', 7, 'artifacts/cd/cde.png', undefined],
    ]);
    expect(groups[0]!.modified).toBe(5);
    // What names the group must not name another one that only starts the same.
    expect(groups[1]!.base).toBe('artifacts/ab/abc.');
  });
});

const DAY = 24 * 60 * 60 * 1000;
const NOW = 100 * DAY;
const item = (id: string, over: Partial<Judged> = {}): Judged =>
  ({ id, source: 'render', size: 10, modified: NOW - 10 * DAY, disk: null, used: false, busy: false, ...over });

describe('cleanup', () => {
  const items = [
    item('old'),
    item('fresh', { modified: NOW - DAY }),
    item('shown', { used: true }),
    item('busy', { busy: true }),
    item('upload', { source: 'upload' }),
    item('placed', { source: 'upload', used: true }),
  ];
  const ids = (list: Judged[]) => list.map((each) => each.id);

  test('takes what was asked for and never what is busy or on a canvas', () => {
    expect(ids(selectForCleanup(items, { renders: true, uploads: false, olderThanDays: 7, keepUsed: true }, NOW))).toEqual(['old']);
    expect(ids(selectForCleanup(items, { renders: true, uploads: false, olderThanDays: 0, keepUsed: false }, NOW))).toEqual(['old', 'fresh', 'shown']);
    expect(ids(selectForCleanup(items, { renders: false, uploads: true, olderThanDays: 7, keepUsed: false }, NOW))).toEqual(['upload']);
  });

  test('by itself removes only old renders that no node shows', () => {
    expect(ids(planAutoCleanup(items, { days: 7, minFree: 0 }, { disk: null, free: 0 }, NOW))).toEqual(['old']);
    expect(planAutoCleanup(items, { days: 0, minFree: 0 }, { disk: null, free: 0 }, NOW)).toEqual([]);
  });

  test('frees room on the disk that fills, oldest first, and spares what was just made', () => {
    const renders = [
      item('a', { modified: NOW - 3 * DAY }),
      item('b', { modified: NOW - 2 * DAY }),
      item('c', { modified: NOW - DAY }),
      item('elsewhere', { modified: NOW - 9 * DAY, disk: 'data1' }),
      item('minute', { modified: NOW - 60_000 }),
    ];
    const plan = (minFree: number) => ids(planAutoCleanup(renders, { days: 0, minFree }, { disk: null, free: 100 }, NOW));
    expect(plan(100)).toEqual([]);
    expect(plan(115)).toEqual(['a', 'b']);
    expect(plan(1000)).toEqual(['a', 'b', 'c']);
  });
});
