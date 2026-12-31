import { z } from 'zod';
import type { AnyNodeDefinition } from './define-node.ts';
import type { PortKind } from './media.ts';
import type { NodeRegistry } from './registry.ts';

export const graphNodeSchema = z.object({
  id: z.string().min(1).max(64),
  // A model from a catalogue carries its full name.
  type: z.string().min(1).max(256),
  position: z.object({ x: z.number(), y: z.number() }),
  params: z.record(z.string(), z.unknown()),
});
export const graphEdgeSchema = z.object({
  id: z.string().min(1).max(256),
  source: z.string(),
  sourceHandle: z.string(),
  target: z.string(),
  targetHandle: z.string(),
});
/** A group of nodes that moves and collapses as one. It changes nothing about what is rendered. */
export const graphFolderSchema = z.object({
  id: z.string().min(1).max(64),
  name: z.string().max(80),
  collapsed: z.boolean(),
  nodes: z.array(z.string().max(64)).max(500),
});
export const graphSchema = z.object({
  version: z.literal(1),
  nodes: z.array(graphNodeSchema).max(500),
  edges: z.array(graphEdgeSchema).max(2000),
  folders: z.array(graphFolderSchema).max(200).optional(),
});
export type Folder = z.infer<typeof graphFolderSchema>;
export type GraphNode = z.infer<typeof graphNodeSchema>;
export type GraphEdge = z.infer<typeof graphEdgeSchema>;
export type Graph = z.infer<typeof graphSchema>;

export const emptyGraph = (): Graph => ({ version: 1, nodes: [], edges: [] });

/* ── Handles ─────────────────────────────────────────────────────────────── */

export const inputHandle = (name: string) => `in:${name}`;
export const paramHandle = (name: string) => `param:${name}`;
export const outputHandle = (name: string) => `out:${name}`;

export interface TargetPort {
  handle: string;
  name: string;
  source: 'input' | 'param';
  label: string;
  kind: PortKind;
  accepts: readonly PortKind[];
  optional: boolean;
  sequence: string | null;
}
export interface SourcePort {
  handle: string;
  name: string;
  label: string;
  kind: PortKind;
  /** The node may finish without it. */
  optional: boolean;
  sequence: string | null;
  countedBy: string | null;
}

/** Everything an edge can end at: declared inputs plus connectable params. */
export function targetPorts(definition: AnyNodeDefinition): TargetPort[] {
  const ports: TargetPort[] = Object.entries(definition.inputs).map(([name, port]) => ({
    handle: inputHandle(name),
    name,
    source: 'input',
    label: port.label,
    kind: port.kind,
    accepts: port.accepts,
    optional: port.optional,
    sequence: port.sequence,
  }));
  for (const [name, param] of Object.entries(definition.params)) {
    if (!param.connectable) continue;
    ports.push({
      handle: paramHandle(name),
      name,
      source: 'param',
      label: param.label,
      kind: param.connectable,
      accepts: [param.connectable],
      optional: true,
      sequence: null,
    });
  }
  return ports;
}

/** What the canvas shows: a list of inputs ends with one free port after the last linked one. */
export function visiblePorts(ports: readonly TargetPort[], linked: readonly string[]): TargetPort[] {
  return ports.filter((port) => {
    if (!port.sequence || !port.optional) return true;
    const list = ports.filter((other) => other.sequence === port.sequence);
    return list.indexOf(port) <= list.findLastIndex((other) => linked.includes(other.handle)) + 1;
  });
}

/**
 * A list of outputs shows its first item, everything linked and everything there is a result for.
 * A counted list shows as many as its param asks for, and whatever is still linked beyond that.
 */
export const visibleOutputs = (
  ports: readonly SourcePort[],
  linked: readonly string[],
  produced: readonly string[],
  params: Readonly<Record<string, unknown>> = {},
): SourcePort[] =>
  ports.filter((port) => {
    if (!port.sequence || linked.includes(port.handle)) return true;
    const list = ports.filter((other) => other.sequence === port.sequence);
    if (port.countedBy) return list.indexOf(port) < Number(params[port.countedBy]);
    return port === list[0] || produced.includes(port.name);
  });

export const sourcePorts = (definition: AnyNodeDefinition): SourcePort[] =>
  Object.entries(definition.outputs).map(([name, port]) => ({
    handle: outputHandle(name),
    name,
    label: port.label,
    kind: port.kind,
    optional: port.optional,
    sequence: port.sequence,
    countedBy: port.countedBy ?? null,
  }));

/* ── Traversal ───────────────────────────────────────────────────────────── */

function reach(start: Iterable<string>, next: Map<string, string[]>): Set<string> {
  const seen = new Set<string>();
  const stack = [...start];
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    stack.push(...(next.get(id) ?? []));
  }
  return seen;
}

function adjacency(edges: readonly GraphEdge[], from: 'source' | 'target') {
  const to = from === 'source' ? 'target' : 'source';
  const map = new Map<string, string[]>();
  for (const edge of edges) {
    const list = map.get(edge[from]);
    if (list) list.push(edge[to]);
    else map.set(edge[from], [edge[to]]);
  }
  return map;
}

/** The nodes themselves plus everything they depend on. */
export const withAncestors = (graph: Pick<Graph, 'edges'>, ids: Iterable<string>) =>
  reach(ids, adjacency(graph.edges, 'target'));

/** The nodes themselves plus everything that depends on them. */
export const withDescendants = (graph: Pick<Graph, 'edges'>, ids: Iterable<string>) =>
  reach(ids, adjacency(graph.edges, 'source'));

/** Dependencies first. Throws on a cycle. */
export function topologicalOrder(graph: Pick<Graph, 'nodes' | 'edges'>): GraphNode[] {
  const pending = new Map(graph.nodes.map((node) => [node.id, 0]));
  for (const edge of graph.edges) {
    if (pending.has(edge.source) && pending.has(edge.target)) {
      pending.set(edge.target, pending.get(edge.target)! + 1);
    }
  }
  const byId = new Map(graph.nodes.map((node) => [node.id, node]));
  const outgoing = adjacency(graph.edges, 'source');
  const ready = graph.nodes.filter((node) => pending.get(node.id) === 0).map((node) => node.id);
  const order: GraphNode[] = [];
  for (let i = 0; i < ready.length; i++) {
    const id = ready[i]!;
    order.push(byId.get(id)!);
    for (const target of outgoing.get(id) ?? []) {
      const left = pending.get(target);
      if (left === undefined) continue;
      pending.set(target, left - 1);
      if (left === 1) ready.push(target);
    }
  }
  if (order.length !== graph.nodes.length) throw new Error('В графе есть цикл');
  return order;
}

/* ── Validation, shared by the canvas and the API ────────────────────────── */

export interface ConnectionLike {
  source: string | null;
  sourceHandle?: string | null | undefined;
  target: string | null;
  targetHandle?: string | null | undefined;
}

export type ConnectionCheck =
  | { ok: true; kind: PortKind }
  | { ok: false; reason: string; mismatch?: { from: PortKind; to: readonly PortKind[] } };

export function checkConnection(
  registry: NodeRegistry,
  graph: Pick<Graph, 'edges'> & { nodes: readonly (Pick<GraphNode, 'id' | 'type'> & Partial<Pick<GraphNode, 'params'>>)[] },
  connection: ConnectionLike,
): ConnectionCheck {
  const { source, target } = connection;
  if (!source || !target) return { ok: false, reason: 'Соединение не завершено' };
  if (source === target) return { ok: false, reason: 'Нельзя соединить ноду саму с собой' };

  const definitionOf = (id: string) => {
    const node = graph.nodes.find((candidate) => candidate.id === id);
    return node && registry.of(node);
  };
  const from = definitionOf(source);
  const to = definitionOf(target);
  if (!from || !to) return { ok: false, reason: 'Неизвестная нода' };

  const output = sourcePorts(from).find((port) => port.handle === connection.sourceHandle);
  const input = targetPorts(to).find((port) => port.handle === connection.targetHandle);
  if (!output || !input) return { ok: false, reason: 'Неизвестный порт' };

  if (!input.accepts.includes(output.kind)) {
    return {
      ok: false,
      reason: `Порт «${input.label}» принимает ${input.accepts.join(' / ')}, а не ${output.kind}`,
      mismatch: { from: output.kind, to: input.accepts },
    };
  }
  if (withDescendants(graph, [target]).has(source)) {
    return { ok: false, reason: 'Соединение создаёт цикл' };
  }
  return { ok: true, kind: output.kind };
}

export interface GraphIssue {
  nodeId: string;
  message: string;
}

/** Structural problems of one node: missing inputs, bad params, broken edges. */
export function nodeIssues(
  registry: NodeRegistry,
  graph: Graph,
  node: GraphNode,
  /** A draft render pays nobody, so it does not miss an account. */
  { draft = false }: { draft?: boolean } = {},
): GraphIssue[] {
  const definition = registry.of(node);
  if (!definition) return [{ nodeId: node.id, message: `Неизвестный тип ноды «${node.type}»` }];

  const messages: string[] = [];
  const incoming = graph.edges.filter((edge) => edge.target === node.id);
  const connected = new Set(incoming.map((edge) => edge.targetHandle));

  for (const port of targetPorts(definition)) {
    if (!port.optional && !connected.has(port.handle)) {
      messages.push(`Не подключён вход «${port.label}»`);
    }
  }
  for (const edge of incoming) {
    const others = { nodes: graph.nodes, edges: graph.edges.filter((e) => e !== edge) };
    const check = checkConnection(registry, others, edge);
    if (!check.ok) messages.push(check.reason);
  }
  if (connected.size !== incoming.length) messages.push('К одному входу подключено несколько связей');

  let valid = true;
  for (const [name, param] of Object.entries(definition.params)) {
    if (connected.has(paramHandle(name))) continue;
    const value = node.params[name] ?? param.default;
    if (param.control.type === 'asset' && value === null) {
      messages.push(`Выберите файл: «${param.label}»`);
      valid = false;
      continue;
    }
    if (param.control.type === 'character' && value === null) {
      messages.push('Выберите персонажа');
      valid = false;
      continue;
    }
    if (param.control.type === 'account' && !param.control.optional && value === null && !draft) {
      messages.push('Выберите аккаунт, который платит за запрос');
      valid = false;
      continue;
    }
    const parsed = param.schema.safeParse(value);
    if (!parsed.success) {
      messages.push(`${param.label}: ${parsed.error.issues[0]?.message ?? 'неверное значение'}`);
      valid = false;
    }
  }
  if (valid && ![...connected].some((handle) => handle.startsWith('param:'))) {
    const message = definition.validate({ ...definition.defaults, ...node.params });
    if (message) messages.push(message);
  }
  return messages.map((message) => ({ nodeId: node.id, message }));
}
