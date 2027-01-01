import { describe, expect, test } from 'bun:test';
import type { Artifact } from '@remppeg/node-sdk';
import { finalOutputs, renderKey } from '../src/dc0-results.ts';

const number = (value: number): Artifact => ({ kind: 'number', value, hash: `h${value}` });
const job = (id: string, dependsOn: string[] = [], over: Partial<Parameters<typeof finalOutputs>[0][number]> = {}) => ({
  id, dependsOn, draft: false, status: 'completed' as const, outputsJson: { value: number(1) },
  projectId: 'p', nodeId: id, nodeType: 'value.number', finishedAt: null, ...over,
});
const names = (rows: ReturnType<typeof job>[]) => finalOutputs(rows).map(({ row, output }) => `${row.id}.${output}`);

describe('what of a run goes to DC0', () => {
  test('the results, not the steps on the way', () => {
    expect(names([job('a'), job('b', ['a']), job('c', ['b'], { status: 'cached' }), job('side', ['a'])])).toEqual(['c.value', 'side.value']);
  });

  test('neither drafts nor what did not finish', () => {
    expect(names([job('draft', [], { draft: true }), job('broken', [], { status: 'error' })])).toEqual([]);
    // A step before a node that failed was used by it, so it is no result either.
    expect(names([job('a'), job('b', ['a'], { status: 'error' })])).toEqual([]);
  });

  test('every output of a node, and no characters', () => {
    const outputsJson = {
      first: number(1),
      second: number(2),
      who: { kind: 'character', hash: 'c', characterId: 'x', name: 'n', description: '', photos: [] } as Artifact,
    };
    expect(names([job('a', [], { outputsJson })])).toEqual(['a.first', 'a.second']);
  });

  test('the same result has the same key, another content another one', () => {
    expect(renderKey('p', 'n', 'video', number(1))).toBe(renderKey('p', 'n', 'video', number(1)));
    expect(renderKey('p', 'n', 'video', number(1))).not.toBe(renderKey('p', 'n', 'video', number(2)));
  });
});
