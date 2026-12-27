import { withAncestors, type Graph, type GraphEdge, type GraphIssue, type GraphNode } from '@remppeg/node-sdk';
import { CALL_PREFIX, defineCallable, fieldsOf, INPUT_TYPE, OUTPUT_TYPE, testParam, type Callable } from './nodes.ts';

export interface CalledProject {
  name: string;
  graph: Graph;
}

/** The doors of a project, or null when it has none and cannot be called. */
export function callableOf(projectId: string, { name, graph }: CalledProject): Callable | null {
  const inputs = graph.nodes.find((node) => node.type === INPUT_TYPE);
  const output = graph.nodes.find((node) => node.type === OUTPUT_TYPE);
  if (!inputs && !output) return null;
  return { projectId, name, inputs: fieldsOf(inputs?.params), outputs: fieldsOf(output?.params) };
}

export const calledId = (type: string) => (type.startsWith(CALL_PREFIX) ? type.slice(CALL_PREFIX.length) : null);

/** Nodes of a called project are named after the node that calls it. */
export const SEPARATOR = '/';
export const ownerOf = (nodeId: string) => nodeId.split(SEPARATOR, 1)[0]!;

const DEPTH = 5;

export interface Expansion {
  graph: Graph;
  /** Calls that cannot be made, by the calling node; it stays in the graph as it was. */
  issues: GraphIssue[];
  /** Every project whose nodes ended up in the graph: their files are needed too. */
  projects: Set<string>;
  callables: Callable[];
}

/**
 * Puts the nodes of every called project in place of the node that calls it. The Output Response
 * takes the id of that node, so the links out of it stay as they are, and Input Request gives way
 * to whatever the caller has linked or typed. The result is an ordinary graph: the cache, the
 * queue and the workers need not know that projects call each other.
 */
export async function expandProjects(
  graph: Graph,
  load: (projectId: string) => Promise<CalledProject | null>,
  chain: readonly string[] = [],
): Promise<Expansion> {
  const issues: GraphIssue[] = [];
  const projects = new Set<string>();
  const callables: Callable[] = [];
  let nodes = [...graph.nodes];
  let edges = [...graph.edges];

  for (const call of graph.nodes) {
    const projectId = calledId(call.type);
    if (!projectId) continue;
    const fail = (message: string) => void issues.push({ nodeId: call.id, message });

    const project = await load(projectId);
    if (!project) {
      fail('Вызываемый проект удалён');
      continue;
    }
    const callable = callableOf(projectId, project);
    if (callable) callables.push(callable);
    if (chain.includes(projectId) || chain.length >= DEPTH) {
      fail(chain.includes(projectId) ? `Проект «${project.name}» вызывает сам себя` : 'Слишком много вложенных проектов');
      continue;
    }

    const sub = await expandProjects(project.graph, load, [...chain, projectId]);
    const outputs = sub.graph.nodes.filter((node) => node.type === OUTPUT_TYPE && !node.id.includes(SEPARATOR));
    // Output Responses of projects called inside carry plain ids too, but they are not this one's.
    const own = outputs.filter((node) => project.graph.nodes.some((n) => n.id === node.id && n.type === OUTPUT_TYPE));
    if (own.length !== 1) {
      fail(own.length === 0 ? `В проекте «${project.name}» нет ноды Output Response` : `В проекте «${project.name}» несколько Output Response`);
      continue;
    }
    if (sub.issues.length > 0) {
      sub.issues.forEach((issue) => fail(`«${project.name}»: ${issue.message}`));
      continue;
    }
    const output = own[0]!;

    // Only what leads to the response is worth rendering.
    const needed = withAncestors(sub.graph, [output.id]);
    let inner = sub.graph.nodes.filter((node) => needed.has(node.id));
    let links = sub.graph.edges.filter((edge) => needed.has(edge.source) && needed.has(edge.target));

    const incoming = edges.filter((edge) => edge.target === call.id);
    const taken = new Set<GraphEdge>();
    inner = inner.flatMap((node) => {
      if (node.type !== INPUT_TYPE) return [node];
      const params = { ...node.params };
      const kept = fieldsOf(node.params).filter((field) => {
        const handle = `out:${field.name}`;
        const given = incoming.find((edge) => edge.targetHandle === `in:${field.name}` || edge.targetHandle === `param:${field.name}`);
        const used = links.some((edge) => edge.source === node.id && edge.sourceHandle === handle);
        if (given) {
          taken.add(given);
          // Named after the caller, so that the prefix below leaves it alone.
          links = links.map((edge) =>
            edge.source === node.id && edge.sourceHandle === handle
              ? { ...edge, source: `^${given.source}`, sourceHandle: given.sourceHandle }
              : edge,
          );
          return false;
        }
        const typed = call.params[field.name];
        if (typed !== undefined && typed !== null && typed !== '') params[testParam(field.name)] = typed;
        return used;
      });
      return kept.length > 0 ? [{ ...node, params: { ...params, fields: kept } }] : [];
    });

    for (const edge of incoming) {
      const name = edge.targetHandle.slice(edge.targetHandle.indexOf(':') + 1);
      if (!taken.has(edge) && !callable?.inputs.some((field) => field.name === name)) {
        fail(`У проекта «${project.name}» больше нет входа «${name}»`);
      }
    }

    const rename = (id: string) =>
      id.startsWith('^') ? id.slice(1) : id === output.id ? call.id : `${call.id}${SEPARATOR}${id}`;
    nodes = nodes.flatMap((node): GraphNode[] =>
      node === call || node.id === call.id ? inner.map((n) => ({ ...n, id: rename(n.id) })) : [node],
    );
    edges = [
      ...edges.filter((edge) => edge.target !== call.id),
      ...links.map((edge) => ({
        ...edge,
        id: `${call.id}${SEPARATOR}${edge.id}`,
        source: rename(edge.source),
        target: rename(edge.target),
      })),
    ];
    projects.add(projectId);
    sub.projects.forEach((id) => projects.add(id));
    callables.push(...sub.callables);
  }

  return { graph: { version: 1, nodes, edges }, issues, projects, callables };
}

export const callableDefinition = (callable: Callable) => defineCallable(callable);
