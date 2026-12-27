import { describe, expect, test } from 'bun:test';
import { graphSchema, type Folder } from '@remppeg/node-sdk';
import { folderOrigin, folderView, grouped, real, without } from '../src/lib/folders.ts';
import type { FlowEdge, FlowNode } from '../src/store/editor.ts';

const node = (id: string, type: string, x: number, y: number): FlowNode => ({
  id, type: 'card', position: { x, y }, data: { type, params: {} },
});
const edge = (source: string, out: string, target: string, into: string): FlowEdge => ({
  id: `${source}-${target}-${into}`, source, sourceHandle: `out:${out}`, target, targetHandle: `in:${into}`,
});

// picture → [ video → grade ] → blur
const nodes = [
  node('picture', 'source.image', 0, 0),
  node('video', 'adapter.image-to-video', 400, 100),
  node('grade', 'color.grade', 800, 60),
  node('blur', 'transform.scale', 1200, 0),
];
const edges = [
  edge('picture', 'image', 'video', 'image'),
  edge('video', 'video', 'grade', 'video'),
  edge('grade', 'video', 'blur', 'video'),
];
const folder = (collapsed: boolean): Folder => ({ id: 'f', name: 'Look', collapsed, nodes: ['video', 'grade'] });

describe('folders', () => {
  test('a node is in one folder, and an empty folder is gone', () => {
    const first = grouped([], 'a', 'A', ['1', '2']);
    const second = grouped(first, 'b', 'B', ['2']);
    expect(second.map((f) => f.nodes)).toEqual([['1'], ['2']]);
    expect(grouped(second, 'c', 'C', ['1', '2']).map((f) => f.id)).toEqual(['c']);
    expect(without(first, ['1', '2'])).toEqual([]);
    expect(without(first, ['9'])).toEqual(first);
  });

  test('the graph keeps them, and graphs without them stay as they were', () => {
    const graph = { version: 1, nodes: [], edges: [] };
    expect(graphSchema.parse(graph)).toEqual(graph as never);
    const filed = { ...graph, folders: [folder(true)] };
    expect(graphSchema.parse(filed)).toEqual(filed as never);
  });

  test('an open folder is a frame behind its nodes, and nothing else changes', () => {
    const view = folderView(nodes, edges, [folder(false)], {});
    const [frame, ...rest] = view.nodes;
    expect(frame!.type).toBe('folder');
    expect(frame!.position).toEqual(folderOrigin(folder(false), nodes)!);
    expect(frame!.zIndex).toBe(-1);
    // Reaches past the far corner of its last node.
    expect(frame!.width!).toBeGreaterThan(800 + 280 - frame!.position.x);
    expect(rest).toEqual(nodes);
    expect(view.edges).toEqual(edges);
  });

  test('a collapsed one takes the place of its nodes and of the links to them', () => {
    const view = folderView(nodes, edges, [folder(true)], {});
    expect(view.nodes.map((n) => n.id)).toEqual(['f', 'picture', 'blur']);
    const card = view.nodes[0]!;
    if (card.type !== 'folder') throw new Error('no card');
    // It does not jump when it collapses.
    expect(card.position).toEqual(folderView(nodes, edges, [folder(false)], {}).nodes[0]!.position);
    expect(card.data.inputs.map((port) => [port.handle, port.linked])).toEqual([['video~in:image', true]]);
    expect(card.data.outputs.map((port) => [port.handle, port.linked])).toEqual([['grade~out:video', true]]);
    // The link between the two inside is gone, the two crossing the border end at the card.
    expect(view.edges.map((e) => [e.source, e.sourceHandle, e.target, e.targetHandle])).toEqual([
      ['picture', 'out:image', 'f', 'video~in:image'],
      ['f', 'grade~out:video', 'blur', 'in:video'],
    ]);
    expect(view.edges.map((e) => real(e)).map((e) => [e.source, e.sourceHandle, e.target, e.targetHandle]))
      .toEqual([edges[0]!, edges[2]!].map((e) => [e.source, e.sourceHandle, e.target, e.targetHandle]));
  });

  test('a collapsed folder nobody reads still shows what it makes and what it lacks', () => {
    const alone: Folder = { id: 'f', name: 'Look', collapsed: true, nodes: ['video', 'grade'] };
    const card = folderView(nodes.slice(1, 3), [edges[1]!], [alone], {}).nodes[0]!;
    if (card.type !== 'folder') throw new Error('no card');
    expect(card.data.inputs.map((port) => [port.handle, port.linked])).toEqual([['video~in:image', false]]);
    expect(card.data.outputs.map((port) => [port.handle, port.linked])).toEqual([['grade~out:video', false]]);
  });
});
