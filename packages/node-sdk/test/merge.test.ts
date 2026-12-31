import { describe, expect, test } from 'bun:test';
import { graphRevision, mergeGraphs, type Graph, type GraphEdge, type GraphNode } from '../src/index.ts';

const node = (id: string, params: Record<string, unknown> = {}, x = 0): GraphNode => ({ id, type: 'video.trim', position: { x, y: 0 }, params });
const edge = (source: string, target: string): GraphEdge => ({ id: `${source}-${target}`, source, sourceHandle: 'out:video', target, targetHandle: 'in:video' });
const graph = (nodes: GraphNode[], edges: GraphEdge[] = [], folders?: Graph['folders']): Graph => ({ version: 1, nodes, edges, ...(folders ? { folders } : {}) });
const byId = (result: Graph, id: string) => result.nodes.find((n) => n.id === id);

describe('graphRevision', () => {
  test('does not depend on the order of keys', () => {
    expect(graphRevision(graph([node('a', { start: 1, end: 2 })]))).toBe(graphRevision(graph([node('a', { end: 2, start: 1 })])));
  });
  test('changes with the graph', () => {
    expect(graphRevision(graph([node('a')]))).not.toBe(graphRevision(graph([node('a', {}, 1)])));
  });
});

describe('mergeGraphs', () => {
  const base = graph([node('a', { start: 0, end: 5 }), node('b')], [edge('a', 'b')]);

  test('keeps what each side did to different things', () => {
    const mine = graph([node('a', { start: 0, end: 5 }, 100), node('b')], [edge('a', 'b')]);
    const theirs = graph([node('a', { start: 2, end: 5 }), node('b'), node('c')], [edge('a', 'b'), edge('b', 'c')]);
    const result = mergeGraphs(base, mine, theirs);
    expect(byId(result, 'a')).toMatchObject({ position: { x: 100, y: 0 }, params: { start: 2, end: 5 } });
    expect(result.nodes.map((n) => n.id).sort()).toEqual(['a', 'b', 'c']);
    expect(result.edges).toHaveLength(2);
  });

  test('a removal holds, and takes its links with it', () => {
    const theirs = graph([node('a', { start: 0, end: 5 })]);
    const mine = graph([node('a', { start: 0, end: 5 }), node('b'), node('c')], [edge('a', 'b'), edge('b', 'c')]);
    const result = mergeGraphs(base, mine, theirs);
    expect(result.nodes.map((n) => n.id).sort()).toEqual(['a', 'c']);
    expect(result.edges).toEqual([]);
  });

  test('one input keeps one link: mine', () => {
    const two = graph([node('a'), node('b'), node('t')]);
    const mine = { ...two, edges: [edge('a', 't')] };
    const theirs = { ...two, edges: [edge('b', 't')] };
    expect(mergeGraphs(two, mine, theirs).edges.map((e) => e.source)).toEqual(['a']);
    expect(mergeGraphs(two, theirs, mine).edges.map((e) => e.source)).toEqual(['b']);
  });

  test('a node is in one folder at most, and only an existing one', () => {
    const folder = (id: string, nodes: string[]) => ({ id, name: id, collapsed: false, nodes });
    const mine = { ...base, folders: [folder('mine', ['a'])] };
    const theirs = { ...base, folders: [folder('theirs', ['a', 'b', 'gone'])] };
    const result = mergeGraphs(base, mine, theirs);
    expect(result.folders?.flatMap((f) => f.nodes).sort()).toEqual(['a', 'b']);
  });

  test('nothing of one side changes nothing', () => {
    const theirs = graph([node('a', { start: 1 })]);
    expect(graphRevision(mergeGraphs(base, base, theirs))).toBe(graphRevision(theirs));
    expect(graphRevision(mergeGraphs(base, theirs, base))).toBe(graphRevision(theirs));
  });
});
