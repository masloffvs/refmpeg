import { describe, expect, test } from 'bun:test';
import type { Graph } from '@remppeg/node-sdk';
import { DC0_TABLES, dc0Schema, dc0SettingsSchema } from '@remppeg/protocol';
import { paramStrings, renameIds, settled, snapshotHash, snapshotSchema, type Snapshot } from '../src/dc0-snapshot.ts';

const ASSET = '11111111-1111-4111-8111-111111111111';
const COPY = '22222222-2222-4222-8222-222222222222';
const graph: Graph = {
  version: 1,
  edges: [],
  nodes: [
    { id: 'src', type: 'source.video', position: { x: 0, y: 0 }, params: { asset: ASSET } },
    { id: 'deep', type: 'x', position: { x: 0, y: 0 }, params: { list: [{ file: ASSET }], text: `about ${ASSET}` } },
  ],
};
const snapshot: Snapshot = {
  version: 1,
  project: { id: '33333333-3333-4333-8333-333333333333', name: 'Reels', role: null, graph, viewport: null },
  superProject: null,
  assets: [{ id: ASSET, name: 'clip.mp4', key: 'a'.repeat(64), ext: 'mp4' }],
  characters: [],
  models: [],
  archives: [],
};

describe('the state of a project', () => {
  test('is read back as it was written', () => {
    expect(snapshotSchema.parse(JSON.parse(JSON.stringify(snapshot)))).toEqual(snapshot);
  });

  test('cannot name a path outside of its own folder', () => {
    const bad = { ...snapshot, assets: [{ ...snapshot.assets[0]!, ext: '../x' }] };
    expect(snapshotSchema.safeParse(bad).success).toBe(false);
    expect(snapshotSchema.safeParse({ ...snapshot, archives: ['../../etc'] }).success).toBe(false);
  });

  test('is the same wherever the canvas was scrolled, and another after an edit', () => {
    const scrolled = { ...snapshot, project: { ...snapshot.project, viewport: { x: 5, y: 5, zoom: 2 } } };
    expect(snapshotHash(scrolled)).toBe(snapshotHash(snapshot));
    expect(snapshotHash({ ...snapshot, project: { ...snapshot.project, name: 'Other' } })).not.toBe(snapshotHash(snapshot));
  });

  test('a copy names its own files', () => {
    expect([...paramStrings(graph)]).toContain(ASSET);
    const copy = renameIds(graph, new Map([[ASSET, COPY]]));
    expect(copy.nodes[0]!.params).toEqual({ asset: COPY });
    // Only whole values are ids: a text that mentions one stays.
    expect(copy.nodes[1]!.params).toEqual({ list: [{ file: COPY }], text: `about ${ASSET}` });
    expect(graph.nodes[0]!.params).toEqual({ asset: ASSET });
  });

  test('waits until nobody is editing', () => {
    const now = Date.now();
    const ago = (seconds: number) => new Date(now - seconds * 1000);
    expect(settled(ago(60), null, now)).toBe(true);
    expect(settled(ago(5), null, now)).toBe(false);
    expect(settled(ago(60), ago(60), now)).toBe(false);
    expect(settled(ago(60), ago(600), now)).toBe(true);
  });
});

describe('the file for DC0', () => {
  const file = JSON.parse(JSON.stringify(dc0Schema)) as {
    tables: { name: string; price: number }[]; materializer: { tables: { table: string }[] };
  };

  test('opens every table to the key that restores, for free', () => {
    const tables = Object.values(DC0_TABLES).sort();
    expect(file.tables.map((table) => table.name).sort()).toEqual(tables);
    expect(file.materializer.tables.map((grant) => grant.table).sort()).toEqual(tables);
    expect(file.tables.every((table) => table.price === 0)).toBe(true);
  });

  test('the address of DC0 is an http one', () => {
    const settings = { renders: true, backups: true };
    expect(dc0SettingsSchema.safeParse({ url: 'http://10.0.0.2:3000', ...settings }).success).toBe(true);
    for (const url of ['file:///etc/passwd', '10.0.0.2', 'http://', 'http://a/b?c=1']) {
      expect(dc0SettingsSchema.safeParse({ url, ...settings }).success).toBe(false);
    }
  });
});
