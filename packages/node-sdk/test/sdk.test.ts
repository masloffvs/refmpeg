import { describe, expect, test } from 'bun:test';
import {
  checkConnection, createRegistry, defineNode, emptyGraph, nodeIssues, Param, Port,
  topologicalOrder, withAncestors, withDescendants, type Graph, type MediaFile,
} from '../src/index.ts';
import { FFmpegCommand, type FFmpegInvocation } from '../src/ffmpeg.ts';
import { canonicalJson, computeInputHash } from '../src/hash.ts';

/** Copied verbatim from the specification: this is the DX contract. */
const TrimNode = defineNode({
  id: 'video.trim',
  meta: {
    title: 'Trim Video',
    category: 'editing',
    icon: 'material-symbols:content-cut-rounded',
    description: 'Обрезка видео по начальному и конечному времени',
  },
  inputs: {
    video: Port.video({ label: 'Source' }),
  },
  outputs: {
    video: Port.video({ label: 'Trimmed' }),
  },
  params: {
    start: Param.number({ label: 'Start (sec)', default: 0, min: 0, step: 0.1 }),
    end: Param.number({ label: 'End (sec)', default: 5, min: 0.1, step: 0.1 }),
    accurate: Param.boolean({ label: 'Frame-accurate re-encode', default: true }),
  },
  async processing({ inputs, params, ctx }) {
    const outPath = ctx.tempFile('.mp4');
    await ctx.ffmpeg()
      .input(inputs.video.path)
      .setStartTime(params.start)
      .setDuration(params.end - params.start)
      .output(outPath, { reencode: params.accurate })
      .run();
    return { video: outPath };
  },
});

const AudioNode = defineNode({
  id: 'audio.gen',
  meta: { title: 'A', category: 'source', icon: 'material-symbols:abc', description: '' },
  inputs: {},
  outputs: { audio: Port.audio({ label: 'Audio' }), level: Port.number({ label: 'Level' }) },
  params: {},
  processing: () => ({ audio: '/a.flac', level: 3 }),
});

const WaveNode = defineNode({
  id: 'adapter.wave',
  meta: { title: 'W', category: 'adapter', icon: 'material-symbols:abc', description: '' },
  inputs: { audio: Port.audio({ label: 'Audio' }) },
  outputs: { video: Port.video({ label: 'Video' }) },
  params: { height: Param.number({ label: 'Height', default: 1, min: 1, max: 5, connectable: true }) },
  processing: ({ inputs }) => ({ video: inputs.audio.path }),
});

const registry = createRegistry([TrimNode, AudioNode, WaveNode]);

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
const typecheck = <T extends true>(_?: T) => {};

test('types flow from the declaration into processing()', () => {
  defineNode({
    id: 'test.types',
    meta: { title: '', category: 'value', icon: 'material-symbols:abc', description: '' },
    inputs: {
      clip: Port.video({ label: 'c' }),
      layer: Port.video({ label: 'l', accepts: ['image'], optional: true }),
      amount: Port.number({ label: 'n' }),
    },
    outputs: { n: Port.number({ label: 'n' }) },
    params: {
      mode: Param.select({ label: 'm', default: 'a', options: [{ value: 'a', label: '' }, { value: 'b', label: '' }] }),
      file: Param.asset({ label: 'f', accept: 'audio' }),
    },
    processing({ inputs, params }) {
      typecheck<Equal<typeof inputs.clip, MediaFile<'video'>>>();
      typecheck<Equal<typeof inputs.layer, MediaFile<'video'> | MediaFile<'image'> | undefined>>();
      typecheck<Equal<typeof inputs.amount, number>>();
      typecheck<Equal<typeof params.mode, 'a' | 'b'>>();
      typecheck<Equal<typeof params.file, MediaFile<'audio'>>>();
      // @ts-expect-error -- unknown params must not compile
      void params.nope;
      return { n: 1 };
    },
  });
  defineNode({
    id: 'test.output',
    meta: { title: '', category: 'value', icon: 'material-symbols:abc', description: '' },
    inputs: {},
    outputs: { video: Port.video({ label: 'v' }) },
    params: {},
    // @ts-expect-error -- a video output has to be a path, not a number
    processing: () => ({ video: 5 }),
  });
});

test('defineNode rejects a default that breaks its own schema', () => {
  expect(() =>
    defineNode({
      id: 'x.y',
      meta: { title: '', category: 'value', icon: 'material-symbols:abc', description: '' },
      inputs: {}, outputs: {},
      params: { n: Param.number({ label: 'n', default: 9, max: 5 }) },
      processing: () => ({}),
    }),
  ).toThrow('fails its own schema');
});

describe('connections', () => {
  const graph: Graph = {
    version: 1,
    nodes: [
      { id: 'a', type: 'audio.gen', position: { x: 0, y: 0 }, params: {} },
      { id: 'w', type: 'adapter.wave', position: { x: 0, y: 0 }, params: {} },
      { id: 't1', type: 'video.trim', position: { x: 0, y: 0 }, params: {} },
      { id: 't2', type: 'video.trim', position: { x: 0, y: 0 }, params: {} },
    ],
    edges: [
      { id: '1', source: 'a', sourceHandle: 'out:audio', target: 'w', targetHandle: 'in:audio' },
      { id: '2', source: 'w', sourceHandle: 'out:video', target: 't1', targetHandle: 'in:video' },
      { id: '3', source: 't1', sourceHandle: 'out:video', target: 't2', targetHandle: 'in:video' },
    ],
  };
  const check = (source: string, sourceHandle: string, target: string, targetHandle: string) =>
    checkConnection(registry, graph, { source, sourceHandle, target, targetHandle });

  test('audio → video is refused and an adapter is known', () => {
    const result = check('a', 'out:audio', 't2', 'in:video');
    if (result.ok) throw new Error('must be refused');
    expect(result.mismatch).toEqual({ from: 'audio', to: ['video'] });
    expect(registry.adapters('audio', ['video']).map((n) => n.id)).toEqual(['adapter.wave']);
  });
  test('matching kinds and number → param are accepted', () => {
    expect(check('w', 'out:video', 't2', 'in:video').ok).toBe(true);
    expect(check('a', 'out:level', 'w', 'param:height').ok).toBe(true);
  });
  test('cycles, self-links and unknown ports are refused', () => {
    expect(check('t2', 'out:video', 't1', 'in:video')).toMatchObject({ reason: 'Соединение создаёт цикл' });
    expect(check('t1', 'out:video', 't1', 'in:video').ok).toBe(false);
    expect(check('t1', 'out:nope', 't2', 'in:video').ok).toBe(false);
    expect(check('w', 'out:video', 't2', 'param:start').ok).toBe(false);
  });
  test('traversal', () => {
    expect(topologicalOrder(graph).map((n) => n.id)).toEqual(['a', 'w', 't1', 't2']);
    expect([...withAncestors(graph, ['t1'])].sort()).toEqual(['a', 't1', 'w']);
    expect([...withDescendants(graph, ['t1'])].sort()).toEqual(['t1', 't2']);
  });
  test('node issues', () => {
    const lonely = { id: 'x', type: 'video.trim', position: { x: 0, y: 0 }, params: { start: -1 } };
    const issues = nodeIssues(registry, { ...emptyGraph(), nodes: [lonely] }, lonely);
    expect(issues.map((i) => i.message)).toEqual(['Не подключён вход «Source»', 'Start (sec): Не меньше 0']);
    expect(nodeIssues(registry, graph, graph.nodes[2]!)).toEqual([]);
  });
});

describe('hash', () => {
  const base = { nodeType: 'video.trim', version: 1, params: { start: 0, end: 5 }, inputs: { 'in:video': 'abc' } };
  test('ignores key order, reacts to everything else', () => {
    const hash = computeInputHash(base);
    expect(computeInputHash({ ...base, params: { end: 5, start: 0 } })).toBe(hash);
    for (const changed of [
      { ...base, params: { start: 0, end: 5.1 } },
      { ...base, inputs: { 'in:video': 'abd' } },
      { ...base, version: 2 },
      { ...base, nodeType: 'video.crop' },
    ]) expect(computeInputHash(changed)).not.toBe(hash);
  });
  test('canonicalJson drops undefined and keeps array order', () => {
    expect(canonicalJson({ b: [2, 1], a: undefined, c: null })).toBe('{"b":[2,1],"c":null}');
  });
});

describe('ffmpeg builder', () => {
  const capture = async (accurate: boolean) => {
    const calls: FFmpegInvocation[] = [];
    await TrimNode.processing({
      inputs: { video: { kind: 'video', path: '/in.mp4', hash: 'h', info: {} as never } },
      params: { start: 2, end: 5.5, accurate },
      ctx: {
        signal: new AbortController().signal,
        ffmpeg: () => new FFmpegCommand(async (call) => void calls.push(call)),
        ffprobe: async () => ({}) as never,
        tempFile: (ext) => `/out${ext}`,
        writeText: async () => '',
        callModel: async () => null,
      download: async () => '',
      renderProject: async () => ({}),
      ml: async () => ({}),
      readText: async () => '',
      librarySound: async () => '',
      libraryClip: async () => '',
      speak: async () => '',
      reportProgress: () => {},
      },
    });
    return calls[0]!;
  };
  test('accurate trim seeks the input and re-encodes', async () => {
    const { args, expectedDuration } = await capture(true);
    expect(args.slice(0, 4)).toEqual(['-ss', '2', '-i', '/in.mp4']);
    expect(args).toContain('libx264');
    expect(args[args.indexOf('-t') + 1]).toBe('3.5');
    expect(args.at(-1)).toBe('/out.mp4');
    expect(expectedDuration).toBe(3.5);
  });
  test('inaccurate trim stream-copies', async () => {
    const { args } = await capture(false);
    expect(args[args.indexOf('-c') + 1]).toBe('copy');
    expect(args).not.toContain('libx264');
  });
});
