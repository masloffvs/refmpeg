import { describe, expect, test } from 'bun:test';
import { emptyGraph, nodeIssues, withAncestors, type Graph } from '@remppeg/node-sdk';
import { callableDefinition, callableOf, expandProjects, registry } from '@remppeg/nodes';
import { describeGraph, describeType } from '../src/mcp/describe.ts';
import { editGraph, type Operation } from '../src/mcp/edit.ts';
import { extractComponent } from '../src/mcp/extract.ts';

const build = (...operations: Operation[]) => editGraph(emptyGraph(), operations);
const chain = () =>
  build(
    { op: 'add_node', id: 'src', type: 'source.video' },
    { op: 'add_node', id: 'cut', type: 'video.trim', params: { start: 1, end: 3 } },
    { op: 'add_node', id: 'fade', type: 'video.fade' },
    { op: 'add_node', id: 'out', type: 'output.export' },
    { op: 'connect', from: 'src', to: 'cut.video' },
    { op: 'connect', from: 'cut', to: 'fade.video' },
    { op: 'connect', from: 'fade', to: 'out.video' },
  );
const links = (graph: Graph) => graph.edges.map((e) => `${e.source}.${e.sourceHandle} > ${e.target}.${e.targetHandle}`).sort();

describe('editGraph', () => {
  test('adds and links nodes by the names of ports, and lays them out left to right', () => {
    const graph = chain();
    expect(links(graph)).toEqual(['cut.out:video > fade.in:video', 'fade.out:video > out.in:video', 'src.out:video > cut.in:video']);
    const x = graph.nodes.map((node) => node.position.x);
    expect(x).toEqual([...x].sort((a, b) => a - b));
    expect(new Set(x).size).toBe(4);
  });

  test('a failed operation changes nothing and says which and why', () => {
    const graph = chain();
    const before = JSON.stringify(graph);
    const fail = (operation: Operation) => () => editGraph(graph, [{ op: 'remove_node', node: 'out' }, operation]);
    expect(fail({ op: 'set_params', node: 'cut', params: { nope: 1 } })).toThrow(/Operation 2 \(set_params\).*no param "nope".*start/);
    expect(fail({ op: 'set_params', node: 'cut', params: { start: -1 } })).toThrow(/param "start"/);
    expect(fail({ op: 'connect', from: 'cut', to: 'fade.nothing' })).toThrow(/Its inputs: video/);
    expect(fail({ op: 'connect', from: 'fade', to: 'cut.video' })).toThrow(/цикл/);
    expect(fail({ op: 'add_node', type: 'video.nope' })).toThrow(/Unknown node type/);
    expect(fail({ op: 'add_node', type: 'video.trim', id: 'cut' })).toThrow(/already exists/);
    expect(JSON.stringify(graph)).toBe(before);
  });

  test('nodes that nothing feeds are stacked clear of each other', () => {
    const [first, second] = build({ op: 'add_node', type: 'source.color' }, { op: 'add_node', type: 'source.color' }).nodes;
    expect(second!.position.y - first!.position.y).toBeGreaterThanOrEqual(440);
  });

  test('a new link takes the place of the old one', () => {
    const graph = editGraph(chain(), [{ op: 'connect', from: 'src.video', to: 'fade' }]);
    expect(links(graph)).toContain('src.out:video > fade.in:video');
    expect(links(graph)).not.toContain('cut.out:video > fade.in:video');
  });

  test('removing a node takes its links and its place in a folder', () => {
    const grouped = editGraph(chain(), [{ op: 'group', name: 'Начало', nodes: ['cut', 'fade'] }]);
    expect(grouped.folders).toMatchObject([{ name: 'Начало', nodes: ['cut', 'fade'] }]);
    const graph = editGraph(grouped, [{ op: 'remove_node', node: 'cut' }]);
    expect(graph.folders).toMatchObject([{ nodes: ['fade'] }]);
    expect(graph.edges).toHaveLength(1);
    expect(editGraph(graph, [{ op: 'ungroup', folder: 'Начало' }]).folders).toBeUndefined();
  });

  test('a lost field of a door loses its link', () => {
    const graph = build(
      { op: 'add_node', id: 'in', type: 'project.input', params: { fields: [{ name: 'clip', kind: 'video' }] } },
      { op: 'add_node', id: 'cut', type: 'video.trim' },
      { op: 'connect', from: 'in.clip', to: 'cut.video' },
    );
    expect(editGraph(graph, [{ op: 'set_params', node: 'in', params: { fields: [{ name: 'other', kind: 'video' }] } }]).edges).toEqual([]);
  });

  test('a graph and a node type are described by the names that edits take', () => {
    const [cut] = describeGraph(chain(), {}, 'http://host').nodes.filter((node) => node.id === 'cut');
    expect(cut).toMatchObject({ params: { start: 1, end: 3 }, inputs: { video: 'src.video' }, status: 'idle' });
    const concat = describeType(registry.get('video.concat')!);
    expect(concat.inputs).toEqual([expect.objectContaining({ requiredCount: 2 })]);
    for (const definition of registry.all) expect(() => JSON.stringify(describeType(definition))).not.toThrow();
  });
});

describe('extractComponent', () => {
  const PROJECT = '00000000-0000-4000-8000-000000000001';

  async function extracted(graph: Graph, nodes: string[]) {
    const result = extractComponent(graph, { nodes, projectId: PROJECT, callId: 'call' });
    registry.add(callableDefinition(callableOf(PROJECT, { name: 'Part', graph: result.child })!));
    const expansion = await expandProjects(result.parent, async () => ({ name: 'Part', graph: result.child }));
    return { ...result, expansion };
  }

  test('the parent with the component unfolded renders what it rendered before', async () => {
    const graph = chain();
    const { parent, child, inputs, outputs, expansion } = await extracted(graph, ['cut', 'fade']);
    expect(inputs).toEqual([{ name: 'video', kind: 'video' }]);
    expect(outputs).toEqual([{ name: 'video', kind: 'video' }]);
    expect(parent.nodes.map((n) => n.id).sort()).toEqual(['call', 'out', 'src']);
    expect(links(parent)).toEqual(['call.out:video > out.in:video', 'src.out:video > call.in:video']);
    expect(child.nodes.map((n) => n.type).sort()).toEqual(['project.input', 'project.output', 'video.fade', 'video.trim']);
    for (const node of parent.nodes) {
      expect(nodeIssues(registry, parent, node).map((i) => i.message).filter((m) => !m.startsWith('Выберите файл'))).toEqual([]);
    }

    expect(expansion.issues).toEqual([]);
    const flat = expansion.graph;
    const needed = withAncestors(flat, ['out']);
    const types = flat.nodes.filter((n) => needed.has(n.id) && !n.type.startsWith('project.')).map((n) => n.type).sort();
    expect(types).toEqual(['output.export', 'source.video', 'video.fade', 'video.trim']);
    expect(flat.nodes.find((n) => n.type === 'video.trim')!.params).toMatchObject({ start: 1, end: 3 });
  });

  test('one output outside read by two nodes is one input', async () => {
    const graph = editGraph(chain(), [
      { op: 'add_node', id: 'other', type: 'video.fade' },
      { op: 'connect', from: 'src', to: 'other' },
    ]);
    const { inputs, outputs } = await extracted(graph, ['cut', 'other']);
    expect(inputs).toHaveLength(1);
    expect(outputs.map((o) => o.name)).toEqual(['video', 'video_2']);
  });

  test('a number from outside goes into a param of the call', async () => {
    const graph = editGraph(chain(), [
      { op: 'add_node', id: 'n', type: 'value.number', params: { value: 2 } },
      { op: 'connect', from: 'n', to: 'cut.start' },
    ]);
    const { parent, inputs, expansion } = await extracted(graph, ['cut']);
    expect(inputs.map((i) => i.kind).sort()).toEqual(['number', 'video']);
    expect(parent.edges.find((e) => e.source === 'n')!.targetHandle).toBe('param:start');
    expect(expansion.issues).toEqual([]);
    const cut = expansion.graph.nodes.find((n) => n.type === 'video.trim')!;
    expect(expansion.graph.edges.find((e) => e.target === cut.id && e.targetHandle === 'param:start')).toBeDefined();
  });

  test('a part that nothing reads gives what its last nodes make', async () => {
    const graph = editGraph(chain(), [{ op: 'remove_node', node: 'out' }]);
    const { outputs } = await extracted(graph, ['cut', 'fade']);
    expect(outputs).toEqual([{ name: 'video', kind: 'video' }]);
  });

  test('refuses what cannot become one node', () => {
    const graph = chain();
    const extract = (from: Graph, nodes: string[]) => () => extractComponent(from, { nodes, projectId: PROJECT });
    expect(extract(graph, ['cut', 'out'])).toThrow(/comes back/);
    expect(extract(graph, ['nope'])).toThrow(/No node "nope"/);
    const held = editGraph(graph, [{ op: 'set_params', node: 'src', params: { asset: PROJECT } }]);
    expect(extract(held, ['src', 'cut'])).toThrow(/holds a file/);
  });
});
