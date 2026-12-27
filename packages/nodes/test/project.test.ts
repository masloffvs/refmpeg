import { describe, expect, test } from 'bun:test';
import { graphSchema, nodeIssues, sourcePorts, targetPorts, type Graph } from '@remppeg/node-sdk';
import { callableDefinition, callableOf, expandProjects, fieldsOf, registry, type CalledProject } from '../src/index.ts';

const node = (id: string, type: string, params: Record<string, unknown> = {}) => ({ id, type, position: { x: 0, y: 0 }, params });
const edge = (source: string, sourceHandle: string, target: string, targetHandle: string) =>
  ({ id: `${source}-${target}-${targetHandle}`, source, sourceHandle, target, targetHandle });
const graph = (nodes: Graph['nodes'], edges: Graph['edges'] = []): Graph => ({ version: 1, nodes, edges });

const request = node('in', 'project.input', {
  fields: [{ name: 'clip', kind: 'video' }, { name: 'title', kind: 'string' }],
  test_title: 'Проба',
});
const response = node('out', 'project.output', { fields: [{ name: 'result', kind: 'video' }] });
/** clip → blur → text(title) → result, plus a node that leads nowhere. */
const caption: CalledProject = {
  name: 'Caption',
  graph: graph(
    [request, node('blur', 'color.blur'), node('text', 'composite.text'), response, node('side', 'color.blur')],
    [
      edge('in', 'out:clip', 'blur', 'in:video'),
      edge('blur', 'out:video', 'text', 'in:video'),
      edge('in', 'out:title', 'text', 'param:text'),
      edge('text', 'out:video', 'out', 'in:result'),
      edge('in', 'out:clip', 'side', 'in:video'),
    ],
  ),
};
const projects: Record<string, CalledProject> = { p1: caption };
const load = async (id: string) => projects[id] ?? null;
const links = (g: Graph) => g.edges.map((e) => `${e.source}.${e.sourceHandle}→${e.target}.${e.targetHandle}`).sort();

describe('doors of a project', () => {
  test('their ports are the fields written into them', () => {
    const input = registry.of(request)!;
    expect(sourcePorts(input).map((p) => [p.name, p.kind])).toEqual([['clip', 'video'], ['title', 'string']]);
    expect(Object.keys(input.params)).toEqual(['fields', 'test_clip', 'test_title']);
    expect(targetPorts(registry.of(response)!).map((p) => p.handle)).toEqual(['in:result']);
    // The same fields give the same definition, so the canvas does not redraw for nothing.
    expect(registry.of({ ...request })).toBe(input);
    expect(sourcePorts(registry.get('project.input')!)).toEqual([]);
  });

  test('half-typed or repeated names give no ports', () => {
    expect(fieldsOf({ fields: [{ name: '1st', kind: 'video' }] })).toEqual([]);
    expect(fieldsOf({ fields: [{ name: 'a', kind: 'video' }, { name: 'a', kind: 'audio' }] })).toEqual([]);
    expect(fieldsOf({ fields: 'x' })).toEqual([]);
    expect(nodeIssues(registry, graph([node('o', 'project.output')]), node('o', 'project.output'))[0]!.message)
      .toBe('Добавьте хотя бы одно поле ответа');
  });

  test('a test file is asked for only while the project is run by hand', () => {
    const messages = nodeIssues(registry, caption.graph, request).map((issue) => issue.message);
    expect(messages).toEqual(['Выберите файл: «Пробное значение: clip»']);
  });

  test('the outside sees a node with those ports', () => {
    const callable = callableOf('p1', caption)!;
    const definition = callableDefinition(callable);
    expect(definition.id).toBe('project:p1');
    expect(targetPorts(definition).map((p) => p.handle)).toEqual(['in:clip', 'param:title']);
    expect(sourcePorts(definition).map((p) => p.handle)).toEqual(['out:result']);
    expect(callableOf('p2', { name: 'x', graph: graph([node('b', 'color.blur')]) })).toBeNull();
  });
});

describe('calling a project', () => {
  const caller = graph(
    [node('video', 'source.video'), node('call', 'project:p1', { title: 'Привет' }), node('after', 'color.blur')],
    [edge('video', 'out:video', 'call', 'in:clip'), edge('call', 'out:result', 'after', 'in:video')],
  );

  test('puts its nodes in place of the call', async () => {
    const { graph: flat, issues, projects: used } = await expandProjects(caller, load);
    expect(issues).toEqual([]);
    expect([...used]).toEqual(['p1']);
    // The response takes the id of the call; the side branch is left behind.
    expect(flat.nodes.map((n) => n.id).sort()).toEqual(['after', 'call', 'call/blur', 'call/in', 'call/text', 'video']);
    expect(flat.nodes.find((n) => n.id === 'call')!.type).toBe('project.output');
    expect(links(flat)).toEqual([
      'call.out:result→after.in:video',
      'call/blur.out:video→call/text.in:video',
      'call/in.out:title→call/text.param:text',
      'call/text.out:video→call.in:result',
      'video.out:video→call/blur.in:video',
    ]);
    // The clip comes from the caller, so no test file is asked for, and the typed title is used.
    const input = flat.nodes.find((n) => n.id === 'call/in')!;
    expect(input.params).toEqual({ fields: [{ name: 'title', kind: 'string' }], test_title: 'Привет' });
    expect(flat.nodes.flatMap((n) => nodeIssues(registry, flat, n)).filter((i) => i.nodeId.startsWith('call'))).toEqual([]);
    expect(graphSchema.safeParse(flat).success).toBe(true);
  });

  test('projects call projects, and one may be called twice', async () => {
    projects.p2 = {
      name: 'Twice',
      graph: graph(
        [node('in', 'project.input', { fields: [{ name: 'clip', kind: 'video' }] }), node('a', 'project:p1'), node('b', 'project:p1'), node('out', 'project.output', { fields: [{ name: 'result', kind: 'video' }] })],
        [edge('in', 'out:clip', 'a', 'in:clip'), edge('a', 'out:result', 'b', 'in:clip'), edge('b', 'out:result', 'out', 'in:result')],
      ),
    };
    const { graph: flat, issues } = await expandProjects(
      graph([node('v', 'source.video'), node('c', 'project:p2')], [edge('v', 'out:video', 'c', 'in:clip')]), load,
    );
    expect(issues).toEqual([]);
    expect(flat.nodes.map((n) => n.id).sort()).toEqual(['c', 'c/a', 'c/a/blur', 'c/a/in', 'c/a/text', 'c/b', 'c/b/blur', 'c/b/in', 'c/b/text', 'v']);
    expect(links(flat)).toContain('v.out:video→c/a/blur.in:video');
    expect(links(flat)).toContain('c/a.out:result→c/b/blur.in:video');
    expect(links(flat)).toContain('c/b.out:result→c.in:result');
  });

  test('says why a call cannot be made', async () => {
    projects.loop = {
      name: 'Loop',
      graph: graph([node('again', 'project:loop'), response], [edge('again', 'out:result', 'out', 'in:result')]),
    };
    projects.bare = { name: 'Bare', graph: graph([request]) };
    const call = async (id: string) =>
      (await expandProjects(graph([node('c', `project:${id}`)]), load)).issues.map((issue) => issue.message);
    expect(await call('gone')).toEqual(['Вызываемый проект удалён']);
    expect(await call('bare')).toEqual(['В проекте «Bare» нет ноды Output Response']);
    expect((await call('loop'))[0]).toContain('вызывает сам себя');
  });
});
