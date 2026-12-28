import { describe, expect, test } from 'bun:test';
import { parseChanges, shotCuts, stillStretches, type Change } from '../src/analysis/changes.ts';
import { readSeen, spread } from '../src/analysis/screen-text.ts';
import { registry } from '../src/index.ts';
import { parseChat, schedule, soundChains } from '../src/reels/chat.ts';
import { formatGraph } from '../src/reels/format-graph.ts';
import { onBeats, recipeMoments, textSlots, titlesAss, zoomsOf, type Recipe } from '../src/reels/format.ts';
import { judge, type Facts } from '../src/reels/retention.ts';
import { placements, seconds } from '../src/sfx/design.ts';

describe('frame changes', () => {
  test('reads what ffmpeg prints about each frame', () => {
    const report = 'frame:0    pts:0       pts_time:0\nlavfi.scd.mafd=0.000\nlavfi.scd.score=0.000\n'
      + 'frame:1    pts:1       pts_time:0.066667\nlavfi.scd.mafd=31.5\nlavfi.scd.score=30.1\nlavfi.scd.time=0.066667\n';
    expect(parseChanges(report)).toEqual([{ at: 0, mafd: 0, score: 0 }, { at: 0.066667, mafd: 31.5, score: 30.1 }]);
  });

  /** Fifteen frames a second, moving unless said otherwise. */
  const film = (length: number, edit: (change: Change) => Change = (c) => c): Change[] =>
    Array.from({ length: length * 15 }, (_, i) => edit({ at: i / 15, mafd: 3, score: 0.5 }));

  test('finds the cuts, and not two in one moment', () => {
    const changes = film(4, (c) => (Math.abs(c.at - 2) < 0.1 ? { ...c, score: 40 } : c));
    expect(shotCuts(changes)).toHaveLength(1);
  });

  test('finds where nothing moves', () => {
    const [still] = stillStretches(film(8, (c) => (c.at >= 2 && c.at < 6 ? { ...c, mafd: 0 } : c)), 1.5);
    expect(still![0]).toBeCloseTo(2, 0);
    expect(still![1]).toBeCloseTo(6, 0);
    expect(stillStretches(film(4), 1.5)).toEqual([]);
  });
});

describe('sound design', () => {
  test('a moment gets a riser and a hit, and the cut beside it stays quiet', () => {
    const list = placements([1, 3.2, 6], [3], [5], true);
    expect(list.map(({ at, kind }) => [at, kind])).toEqual([[1, 'cut'], [3, 'hit'], [3, 'riser'], [5, 'click'], [6, 'cut']]);
    // Two swooshes in a row are not the same one.
    expect(list[0]!.sound).not.toBe(list[4]!.sound);
    expect(placements([], [0.5], [], true).map((p) => p.kind)).toEqual(['hit']);
  });

  test('seconds outside the video are left out', () => {
    expect(seconds('1, 2.5 99 x -1', 10)).toEqual([1, 2.5]);
    expect(seconds('', 10)).toEqual([]);
  });
});

describe('retention', () => {
  const step = 0.05;
  const sound = (length: number, loud: (at: number) => boolean) =>
    Array.from({ length: Math.round(length / step) }, (_, i) => ({ at: i * step, power: loud(i * step) ? 0.1 : 1e-9 }));
  const moving = (length: number) => Array.from({ length: length * 15 }, (_, i) => ({ at: i / 15, mafd: 3, score: i % 45 === 0 ? 30 : 0.5 }));
  const good: Facts = { duration: 9, width: 1080, height: 1920, levels: sound(9, () => true), changes: moving(9), texts: null };

  test('a lively vertical video has nothing to report', () => {
    expect(judge(good)).toEqual([]);
  });

  test('tells of silence, stillness and the wrong frame', () => {
    const problems = judge({
      ...good, width: 1920, height: 1080,
      levels: sound(9, (at) => at > 1 && !(at > 4 && at < 6)),
      changes: moving(9).map((c) => ({ ...c, mafd: 0, score: 0 })),
    }).join('\n');
    expect(problems).toContain('не 9:16');
    expect(problems).toContain('тишина');
    expect(problems).toContain('пауза');
    expect(problems).toContain('стоит на месте');
    expect(judge({ ...good, levels: null }).join()).toContain('нет звука');
  });

  test('judges the words on the screen when somebody has read them', () => {
    const problems = judge({ ...good, texts: [{ at: 4, text: 'Подпись', place: 'bottom', right: false }] }).join('\n');
    expect(problems).toContain('В первые 2 с нет текста');
    expect(problems).toContain('«Подпись» внизу');
  });

  test('takes from the model only frames that were sent', () => {
    const answer = '{"frames":[{"n":2,"text":"b","place":"top"},{"n":9,"text":"z","place":"top"}]}';
    expect(readSeen(answer, [1, 4])).toEqual([{ at: 4, text: 'b', place: 'top', right: false }]);
    expect(() => readSeen('нет', [1])).toThrow('не в том формате');
    expect(spread([1, 2, 3, 4, 5, 6], 3)).toEqual([1, 3, 5]);
  });
});

describe('chat story', () => {
  const lines = parseChat('Привет\n> Здравствуй\n\n я: ты тут?\nДа');

  test('a line is a message, and some are the sender\'s own', () => {
    expect(lines).toEqual([
      { mine: false, text: 'Привет' }, { mine: true, text: 'Здравствуй' }, { mine: true, text: 'ты тут?' }, { mine: false, text: 'Да' },
    ]);
  });

  test('messages come one after another, with dots before the other side', () => {
    const { messages, duration } = schedule(lines, 1, 1.5);
    expect(messages[0]!.at).toBeLessThan(0.5);
    for (let i = 1; i < messages.length; i++) expect(messages[i]!.at).toBeGreaterThan(messages[i - 1]!.at);
    expect(messages.map((m) => m.typing !== null)).toEqual([false, false, false, true]);
    expect(messages[3]!.typing!).toBeGreaterThan(messages[2]!.at);
    expect(duration).toBeCloseTo(messages[3]!.at + 1.5, 2);
    expect(schedule(lines, 2, 1.5).duration).toBeLessThan(duration);
  });

  test('every message has its sound', () => {
    const graph = soundChains(schedule(lines, 1, 1).messages, 8, true, -16).join(';');
    expect(graph).toContain('[1:a]aformat=sample_fmts=fltp:channel_layouts=stereo,asplit=2[c0][c3]');
    expect(graph).toContain('amix=inputs=6');
    expect(soundChains(schedule(lines, 1, 1).messages, 8, false, null).join(';')).toContain('amix=inputs=1');
  });
});

describe('repeat format', () => {
  /** A face of this height at each frame, fifteen a second. */
  const tracks = (heights: (at: number) => number) => ({
    width: 1000, height: 1000,
    frames: Array.from({ length: 90 }, (_, i) => ({ t: i / 15, objects: heights(i / 15) ? [{ box: [400, 300, 100, heights(i / 15)] as [number, number, number, number] }] : [] })),
  });

  test('tells a zoom inside a shot from a closer shot after a cut', () => {
    const found = zoomsOf(tracks((at) => (at < 2 ? (at < 1 ? 200 : 280) : at < 4 ? 260 : 340)), [0, 2, 4, 6]);
    expect(found[0]!.zoom!.at).toBeCloseTo(0.9, 0);
    expect(found[0]!.zoom!.amount).toBeCloseTo(0.4, 1);
    expect(found[1]!.zoom).toBeNull();
    expect(found[2]!.close).toBeGreaterThan(found[1]!.close);
    expect(zoomsOf(tracks(() => 0), [0, 6])).toEqual([{ zoom: null, close: 1 }]);
  });

  test('words that stay over two shots are one place', () => {
    const seen = (at: number, text: string) => ({ at, text, place: 'top' as const, right: false });
    expect(textSlots([seen(1, 'а'), seen(3, 'а'), seen(5, 'б')], [0, 2, 4, 6])).toEqual([
      { from: 0, to: 4, place: 'top' }, { from: 4, to: 6, place: 'top' },
    ]);
  });

  test('cuts move to the beats of the new music, never onto one another', () => {
    expect(onBeats([1, 2.1, 5], [0.9, 2, 4], 8)).toEqual([0.9, 2, 5]);
    expect(onBeats([1, 1.3], [1.15], 8)).toEqual([1, 1.3]);
  });

  const recipe: Recipe = {
    duration: 62,
    shots: Array.from({ length: 31 }, (_, i) => ({ length: 2, zoom: i === 1 ? { at: 0.5, amount: 0.3 } : null, close: i === 2 ? 1.3 : 1 })),
    texts: [{ from: 0, to: 2, place: 'middle' }],
    bpm: 120,
    onBeat: 3,
  };

  test('camera moves land in their shots', () => {
    const moments = recipeMoments(recipe, Array.from({ length: 32 }, (_, i) => i * 2));
    expect(moments.map((m) => [m.at, m.rise, Number(m.amount!.toFixed(2))])).toEqual([[2.5, 0.2, 0.3], [4, 0, 0.3]]);
  });

  test('a long recipe unfolds into nodes that exist, joined in turns', () => {
    const graph = formatGraph(recipe);
    const ids = new Set(graph.nodes.map((node) => node.id));
    expect(ids.size).toBe(graph.nodes.length);
    for (const node of graph.nodes) {
      const definition = registry.get(node.type)!;
      for (const [name, value] of Object.entries(node.params)) expect(definition.params[name]!.schema.parse(value)).toBeDefined();
    }
    for (const edge of graph.edges) {
      const [source, target] = [edge.source, edge.target].map((id) => registry.get(graph.nodes.find((n) => n.id === id)!.type)!);
      expect(Object.keys(source!.outputs)).toContain(edge.sourceHandle.split(':')[1]!);
      expect(Object.keys(target!.inputs)).toContain(edge.targetHandle.split(':')[1]!);
    }
    expect(graph.nodes.filter((n) => n.type === 'video.concat')).toHaveLength(2);
    expect(graph.nodes.filter((n) => n.type === 'source.video')).toHaveLength(31);
    expect(graph.nodes.find((n) => n.type === 'composite.text')!.params.position).toBe('center');
  });

  test('titles cannot carry commands of their own', () => {
    const ass = titlesAss([{ from: 0, to: 2.5, place: 'top', text: 'Жми {\\b1}сюда' }], 1080, 1920);
    expect(ass).toContain('Dialogue: 0,0:00:00.00,0:00:02.50,Title');
    expect(ass).toContain('Жми b1сюда');
  });
});
