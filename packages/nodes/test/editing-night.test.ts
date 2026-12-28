import { describe, expect, test } from 'bun:test';
import { shots } from '../src/editing/beat-cut.ts';
import { accents, beats } from '../src/editing/beats.ts';
import { keepChains, speechFrames, sum } from '../src/editing/jump-cut.ts';
import { layout, reorder } from '../src/editing/montage.ts';
import { standOut } from '../src/reels/importance.ts';
import { onAccent, readMoments, readTimes } from '../src/reels/zoom-nodes.ts';
import { apart, EASINGS, faceOf, zoomFilter, type Easing } from '../src/reels/zoom.ts';
import type { Level } from '../src/split/cuts.ts';

/** Levels of 50 ms: loud where somebody speaks. */
const speech = (seconds: number, spoken: [number, number][]): Level[] =>
  Array.from({ length: seconds * 20 }, (_, i) => ({ at: i / 20, power: spoken.some(([a, b]) => i / 20 >= a && i / 20 < b) ? 0.1 : 1e-6 }));

describe('jump cut', () => {
  const pauses = { sensitivity: 25, minPause: 0.4, padding: 0.1 };

  test('keeps what is spoken with a little around it, and short pauses', () => {
    const levels = speech(10, [[1, 2], [2.2, 3], [6, 7]]);
    expect(speechFrames(levels, 10, 30, pauses)).toEqual([[27, 93], [177, 213]]);
  });

  test('silence alone has no speech in it', () => {
    expect(speechFrames(speech(3, []), 3, 30, pauses)).toEqual([]);
  });

  test('a long sum is a shallow tree', () => {
    const terms = Array.from({ length: 300 }, (_, i) => `x${i}`);
    let depth = 0;
    let deepest = 0;
    for (const char of sum(terms)) deepest = Math.max(deepest, (depth += char === '(' ? 1 : char === ')' ? -1 : 0));
    expect(deepest).toBeLessThan(12);
  });

  test('picture is picked by frames and sound by the same moments', () => {
    const graph = keepChains([[30, 60], [90, 120]], 30).join(';');
    expect(graph).toContain('between(n,30,59)');
    expect(graph).toContain('atrim=start=3.00000:end=4.00000');
    expect(graph).toContain('concat=n=2:v=0:a=1[a]');
  });
});

describe('montage', () => {
  test('the named clips come first, the rest follow', () => {
    expect(reorder(['a', 'b', 'c'], '3 1')).toEqual(['c', 'a', 'b']);
    expect(reorder(['a', 'b'], '')).toEqual(['a', 'b']);
    expect(() => reorder(['a'], '2')).toThrow('Клипа номер 2 нет');
  });

  test('neighbours share the frames of a transition', () => {
    const parts = layout([90, 90, 90], 15);
    expect(parts).toEqual([{ from: 0, body: 75, tail: 15 }, { from: 15, body: 60, tail: 15 }, { from: 15, body: 75, tail: 0 }]);
    const shown = parts.reduce((total, part) => total + part.body + part.tail, 0);
    expect(shown).toBe(270 - 2 * 15);
  });
});

describe('beats', () => {
  const step = 256 / 11025;
  /** A thump every `period` seconds over a quiet hum. */
  const drums = (seconds: number, period: number): Level[] =>
    Array.from({ length: Math.floor(seconds / step) }, (_, i) => {
      const at = i * step;
      return { at, power: (at + period - 0.2) % period < 0.05 ? 0.3 : 0.001 };
    });

  test('finds the tempo and where the beats fall', () => {
    for (const tempo of [90, 120, 140]) {
      const found = beats(drums(30, 60 / tempo))!;
      expect(60 / found.period).toBeCloseTo(tempo, 0);
      // The last beat is still on a thump: the period did not drift.
      const last = found.times.at(-1)!;
      const off = ((last - 0.2) % (60 / tempo) + 60 / tempo) % (60 / tempo);
      expect(Math.min(off, 60 / tempo - off)).toBeLessThan(0.07);
    }
  });

  test('an even hum has no beat and no accent', () => {
    const hum = Array.from({ length: 1000 }, (_, i) => ({ at: i * step, power: 0.1 }));
    expect(beats(hum)).toBeNull();
    expect(accents(hum)).toEqual([]);
  });

  test('cuts land on every second beat, and clips take turns', () => {
    const times = [0.5, 1, 1.5, 2, 2.5, 3, 3.5];
    const list = shots(times, 2, 4, 30, [10, 1.2]);
    expect(list.map((shot) => shot.clip)).toEqual([0, 1, 0, 1, 0]);
    expect(list.reduce((total, shot) => total + shot.frames, 0)).toBe(120);
    expect(list[0]).toEqual({ clip: 0, from: 0, frames: 15 });
    expect(list[2]!.from).toBeCloseTo(0.5);
    // The short clip has run out: it starts over.
    expect(list[3]!.from).toBe(0);
  });
});

describe('zoom', () => {
  test('every curve goes from 0 to 1', () => {
    for (const name of Object.keys(EASINGS) as Easing[]) {
      const expression = EASINGS[name].curve('u').replaceAll('if(', 'iff(');
      const run = new Function('u', 'pow', 'sin', 'PI', 'iff', 'lt', `return ${expression}`);
      const at = (u: number) => run(u, Math.pow, Math.sin, Math.PI, (c: boolean, a: number, b: number) => (c ? a : b), (a: number, b: number) => a < b);
      if (name !== 'cut') expect(at(0)).toBeCloseTo(0, 2);
      expect(at(1)).toBeCloseTo(1, 2);
    }
  });

  test('moments do not run into each other', () => {
    const moment = (at: number) => ({ at, rise: 0.2, hold: 1, fall: 0.3 });
    expect(apart([moment(5), moment(1), moment(2)]).map((m) => m.at)).toEqual([1, 5]);
  });

  test('the filter aims at the face inside the frame', () => {
    const filter = zoomFilter([{ at: 1, rise: 0.25, hold: 1, fall: 0.3, face: { x: 100, y: 80 } }], {
      width: 640, height: 360, fps: 30, amount: 0.35, easing: 'out',
    });
    expect(filter).toStartWith("perspective=x0='clip(");
    expect(filter).toEndWith('sense=source:eval=frame:interpolation=cubic');
  });

  test('a face that is seldom seen is no face', () => {
    const frame = (seen: boolean) => ({ t: 0, objects: seen ? [{ box: [10, 20, 20, 20] as [number, number, number, number] }] : [] });
    expect(faceOf({ width: 100, height: 100, frames: [frame(true), frame(true), frame(false)] })).toEqual({ x: 0.2, y: 0.3 });
    expect(faceOf({ width: 100, height: 100, frames: [frame(true), ...Array.from({ length: 9 }, () => frame(false))] })).toBeNull();
  });

  test('reads the seconds that were typed and refuses strange ones', () => {
    expect(readTimes('2.5, 8  1', 10)).toEqual([2.5, 8, 1]);
    expect(() => readTimes('12', 10)).toThrow('не секунда этого ролика');
    expect(() => readTimes(' ', 10)).toThrow('Напишите секунды');
  });

  test('takes from the model only lines that exist', () => {
    expect(readMoments('```json\n{"moments":[2,9,2,1]}\n```', 3)).toEqual([1, 0]);
    expect(readMoments('{"moments":[]}', 3)).toEqual([]);
    expect(() => readMoments('no', 3)).toThrow('не в том формате');
  });

  test('a moment waits for an accent close by', () => {
    expect(onAccent(3, [1, 2.6, 3.9])).toBe(2.6);
    expect(onAccent(3, [1, 5])).toBeNull();
  });

  test('without a model, what is stressed or announced is important', () => {
    const levels = speech(9, [[0, 9]]).map((level) => ({ ...level, power: level.at >= 6 ? 0.8 : 0.05 }));
    const said = (start: number, text: string) => ({ start, end: start + 2.5, text });
    expect(standOut([said(0, 'вот так'), said(3, 'ну и всё'), said(6, 'это самое главное!')], levels)).toEqual([2]);
    expect(standOut([said(0, 'раз'), said(3, 'два'), said(3, 'три')], speech(9, [[0, 9]]))).toEqual([]);
  });
});
