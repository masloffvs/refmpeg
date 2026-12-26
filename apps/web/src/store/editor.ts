import {
  checkConnection, nodeIssues, sourcePorts, targetPorts, withDescendants,
  type AnyNodeDefinition, type Graph, type GraphNode, type PortKind,
} from '@remppeg/node-sdk';
import { defineStored, registry, type StoredManifest } from '@remppeg/nodes';
import {
  isRegression, isTerminal,
  type AssetDTO, type JobDTO, type KeyAccountDTO, type NodeStateDTO, type NodeStates, type OutputsDTO,
} from '@remppeg/protocol';
import type { Edge, EdgeChangeset, Node, NodeChangeset, XYPosition } from '@xyflow/react';
import { create } from 'zustand';

export type FlowNode = Node<{ type: string; params: Record<string, unknown> }, 'card'>;
export type FlowEdge = Edge<{ kind: PortKind }, 'port'>;

export interface Link {
  source: string;
  sourceHandle: string;
  target: string;
  targetHandle: string;
}

interface Snapshot {
  nodes: FlowNode[];
  edges: FlowEdge[];
}

interface EditorState extends Snapshot {
  issues: Record<string, string[]>;
  states: NodeStates;
  /** Last outputs seen per node: shown dimmed while the node waits for a new render. */
  previews: Record<string, OutputsDTO>;
  assets: Record<string, AssetDTO>;
  uploads: Record<string, number>;
  /** Everything that can be put on the canvas: built-in nodes and models from the catalogues. */
  definitions: readonly AnyNodeDefinition[];
  /** Budgets that can pay for a model. */
  accounts: KeyAccountDTO[];
  past: Snapshot[];
  future: Snapshot[];
}

export const useEditor = create<EditorState>(() => ({
  nodes: [],
  edges: [],
  issues: {},
  states: {},
  previews: {},
  assets: {},
  uploads: {},
  definitions: registry.all,
  accounts: [],
  past: [],
  future: [],
}));

const { getState: get, setState: set } = useEditor;

/** Follows the registry, which grows while the editor is open. */
export const useDefinition = (type: string | undefined) => useEditor(() => registry.get(type ?? ''));

export function learnModels(manifests: readonly StoredManifest[]): void {
  for (const manifest of manifests) {
    try {
      registry.add(defineStored(manifest));
    } catch (error) {
      console.warn(`${manifest.type} cannot be a node`, error);
    }
  }
  set({ definitions: registry.all });
}

/* ── Graph ⇄ canvas ──────────────────────────────────────────────────────── */

export const toGraph = ({ nodes, edges }: Snapshot): Graph => ({
  version: 1,
  nodes: nodes.map((node) => ({
    id: node.id,
    type: node.data.type,
    position: { x: Math.round(node.position.x), y: Math.round(node.position.y) },
    params: node.data.params,
  })),
  edges: edges.map(({ id, source, sourceHandle, target, targetHandle }) => ({
    id,
    source,
    sourceHandle: sourceHandle!,
    target,
    targetHandle: targetHandle!,
  })),
});

const toFlowNode = (node: GraphNode): FlowNode => ({
  id: node.id,
  type: 'card',
  position: node.position,
  dragHandle: '.node-drag',
  data: { type: node.type, params: node.params },
});

function toFlowEdge(link: Link, kind: PortKind): FlowEdge {
  return {
    id: `${link.source}:${link.sourceHandle}→${link.target}:${link.targetHandle}`,
    type: 'port',
    ...link,
    data: { kind },
  };
}

const outputKind = (type: string | undefined, handle: string): PortKind =>
  sourcePorts(registry.get(type ?? '')!).find((port) => port.handle === handle)?.kind ?? 'video';

/** Issues depend on structure and params, never on positions, so dragging skips this. */
function withIssues(snapshot: Snapshot): Snapshot & Pick<EditorState, 'issues'> {
  const graph = toGraph(snapshot);
  const issues: Record<string, string[]> = {};
  for (const node of graph.nodes) {
    const found = nodeIssues(registry, graph, node);
    if (found.length > 0) issues[node.id] = found.map((issue) => issue.message);
  }
  return { ...snapshot, issues };
}

export function loadGraph(graph: Graph, assets: AssetDTO[], states: NodeStates): void {
  const types = new Map(graph.nodes.map((node) => [node.id, node.type]));
  const nodes = graph.nodes.filter((node) => registry.get(node.type)).map(toFlowNode);
  const known = new Set(nodes.map((node) => node.id));
  const edges = graph.edges
    .filter((edge) => known.has(edge.source) && known.has(edge.target))
    .map((edge) => toFlowEdge(edge, outputKind(types.get(edge.source), edge.sourceHandle)));
  set({
    ...withIssues({ nodes, edges }),
    assets: Object.fromEntries(assets.map((asset) => [asset.id, asset])),
    states: {},
    previews: {},
    uploads: {},
    past: [],
    future: [],
  });
  applyStates(states);
}

/* ── History ─────────────────────────────────────────────────────────────── */

let lastKey = '';
let lastTime = 0;

/** Call before a change. Repeats with the same key (a slider drag) become one undo step. */
export function remember(key = ''): void {
  const now = Date.now();
  const repeated = key !== '' && key === lastKey && now - lastTime < 1000;
  lastKey = key;
  lastTime = now;
  if (repeated) return;
  const { nodes, edges, past } = get();
  set({ past: [...past.slice(-99), { nodes, edges }], future: [] });
}

function travel(from: 'past' | 'future', to: 'past' | 'future'): void {
  const state = get();
  const target = state[from].at(-1);
  if (!target) return;
  lastKey = '';
  set({
    ...withIssues({ nodes: target.nodes, edges: target.edges }),
    [from]: state[from].slice(0, -1),
    [to]: [...state[to], { nodes: state.nodes, edges: state.edges }],
  });
}
export const undo = () => travel('past', 'future');
export const redo = () => travel('future', 'past');

/* ── Editing ─────────────────────────────────────────────────────────────── */

/** The old result no longer matches; the server confirms or finds a cached one on save. */
function invalidate(ids: string[]): void {
  const { edges, states } = get();
  const next = { ...states };
  for (const id of withDescendants(toGraph({ nodes: [], edges }), ids)) {
    const state = next[id];
    if (!state || (state.status !== 'idle' && !isTerminal(state.status))) continue;
    next[id] = { ...state, status: 'idle', outputs: null, error: null };
  }
  set({ states: next });
}

export function changeNodes(changes: NodeChangeset<FlowNode>): void {
  const { nodes, edges } = get();
  const next = changes.applyTo(nodes);
  set(next.length === nodes.length ? { nodes: next } : withIssues({ nodes: next, edges }));
}

export function changeEdges(changes: EdgeChangeset<FlowEdge>): void {
  const { nodes, edges } = get();
  const next = changes.applyTo(edges);
  if (next.length === edges.length) return set({ edges: next });
  const left = new Set(next.map((edge) => edge.id));
  const targets = edges.filter((edge) => !left.has(edge.id)).map((edge) => edge.target);
  set(withIssues({ nodes, edges: next }));
  invalidate(targets);
}

/** Not randomUUID(): browsers hide it on plain http, unless the address is localhost. */
const newId = () => crypto.getRandomValues(new Uint32Array(1))[0]!.toString(16).padStart(8, '0');

/** The service whose accounts a node chooses from. */
export function providerOf(
  { nodes }: { nodes: readonly { id: string; data: { type: string; params: Record<string, unknown> } }[] },
  nodeId: string | null,
  source: string | { from: string },
): string {
  if (typeof source === 'string') return source;
  const node = nodes.find((node) => node.id === nodeId);
  return String(node?.data.params[source.from] ?? registry.get(node?.data.type ?? '')?.defaults[source.from] ?? '');
}

/**
 * The budget for a new node: the one its neighbours already spend, or the only one there is.
 * Between several nothing is guessed, because they exist to be kept apart.
 */
function defaultAccount(provider: string): string | null {
  const { accounts, nodes } = get();
  const own = accounts.filter((account) => account.provider === provider);
  const used = new Set(nodes.map((node) => node.data.params.account));
  const inUse = own.filter((account) => used.has(account.id));
  return (inUse.length === 1 ? inUse : own.length === 1 ? own : [])[0]?.id ?? null;
}

function insertNode(type: string, position: XYPosition, params: Record<string, unknown>): string {
  const definition = registry.get(type)!;
  const payer = definition.params.account?.control;
  const chosen = { ...definition.defaults, ...params };
  const account = payer?.type === 'account'
    ? { account: defaultAccount(typeof payer.provider === 'string' ? payer.provider : String(chosen[payer.provider.from])) }
    : {};
  const node = toFlowNode({ id: newId(), type, position, params: { ...definition.defaults, ...account, ...params } });
  const { nodes, edges } = get();
  set(
    withIssues({
      nodes: [...nodes.map((n) => (n.selected ? { ...n, selected: false } : n)), { ...node, selected: true }],
      edges,
    }),
  );
  return node.id;
}

/** An input holds one edge, so a new one takes the place of the old one. */
function insertEdge(link: Link): boolean {
  const { nodes, edges } = get();
  const rest = edges.filter(
    (edge) => edge.target !== link.target || edge.targetHandle !== link.targetHandle,
  );
  const check = canConnect(link);
  if (!check.ok) return false;
  set(withIssues({ nodes, edges: [...rest, toFlowEdge(link, check.kind)] }));
  invalidate([link.target]);
  return true;
}

export function canConnect(link: Parameters<typeof checkConnection>[2]) {
  const { nodes, edges } = get();
  return checkConnection(
    registry,
    {
      nodes: nodes.map((node) => ({ id: node.id, type: node.data.type })),
      edges: toGraph({ nodes: [], edges }).edges.filter(
        (edge) => edge.target !== link.target || edge.targetHandle !== link.targetHandle,
      ),
    },
    link,
  );
}

export function addNode(type: string, position: XYPosition, params: Record<string, unknown> = {}) {
  remember();
  return insertNode(type, position, params);
}

export function connect(link: Link): void {
  remember();
  insertEdge(link);
}

/** One end of a link whose other end is still in the air. */
export interface LooseEnd {
  node: string;
  handle: string;
  type: 'source' | 'target';
}

/** The first port of `nodeId` that can finish the link; free ports win over occupied ones. */
export function completeLink(end: LooseEnd, nodeId: string): Link | null {
  const { nodes, edges } = get();
  const definition = registry.get(nodes.find((node) => node.id === nodeId)?.data.type ?? '');
  if (!definition) return null;
  const links: Link[] =
    end.type === 'source'
      ? targetPorts(definition).map((port) => ({
          source: end.node, sourceHandle: end.handle, target: nodeId, targetHandle: port.handle,
        }))
      : sourcePorts(definition).map((port) => ({
          source: nodeId, sourceHandle: port.handle, target: end.node, targetHandle: end.handle,
        }));
  const possible = links.filter((link) => canConnect(link).ok);
  const taken = (link: Link) =>
    edges.some((edge) => edge.target === link.target && edge.targetHandle === link.targetHandle);
  return possible.find((link) => !taken(link)) ?? possible[0] ?? null;
}

export function addConnectedNode(type: string, position: XYPosition, end: LooseEnd): void {
  remember();
  const id = insertNode(type, position, {});
  const link = completeLink(end, id);
  if (link) insertEdge(link);
}

/** Puts `type` between two ports that do not fit each other directly. */
export function insertAdapter(type: string, link: Link): void {
  const { nodes } = get();
  const source = nodes.find((node) => node.id === link.source);
  const target = nodes.find((node) => node.id === link.target);
  if (!source || !target) return;
  remember();
  const id = insertNode(
    type,
    {
      x: (source.position.x + target.position.x) / 2,
      y: (source.position.y + target.position.y) / 2 + 40,
    },
    {},
  );
  const first = completeLink({ node: link.source, handle: link.sourceHandle, type: 'source' }, id);
  if (first) insertEdge(first);
  const second = completeLink({ node: link.target, handle: link.targetHandle, type: 'target' }, id);
  if (second) insertEdge(second);
}

export function setParam(nodeId: string, name: string, value: unknown): void {
  remember(`${nodeId}.${name}`);
  const { nodes, edges } = get();
  // An account belongs to one service: choosing another service chooses again who pays.
  const payer = registry.get(nodes.find((node) => node.id === nodeId)?.data.type ?? '')?.params.account?.control;
  const moved = payer?.type === 'account' && typeof payer.provider !== 'string' && payer.provider.from === name;
  const changes = moved ? { [name]: value, account: defaultAccount(String(value)) } : { [name]: value };
  set(
    withIssues({
      nodes: nodes.map((node) =>
        node.id === nodeId
          ? { ...node, data: { ...node.data, params: { ...node.data.params, ...changes } } }
          : node,
      ),
      edges,
    }),
  );
  invalidate([nodeId]);
}

export function removeNodes(ids: string[]): void {
  remember();
  const { nodes, edges } = get();
  const gone = new Set(ids);
  const orphans = edges.filter((edge) => gone.has(edge.source)).map((edge) => edge.target);
  set(
    withIssues({
      nodes: nodes.filter((node) => !gone.has(node.id)),
      edges: edges.filter((edge) => !gone.has(edge.source) && !gone.has(edge.target)),
    }),
  );
  invalidate(orphans);
}

export function removeEdge(id: string): void {
  remember();
  const { nodes, edges } = get();
  const edge = edges.find((candidate) => candidate.id === id);
  if (!edge) return;
  set(withIssues({ nodes, edges: edges.filter((candidate) => candidate !== edge) }));
  invalidate([edge.target]);
}

/** Copies keep the links between themselves and the links coming in from outside. */
export function duplicateNodes(ids: string[]): void {
  if (ids.length === 0) return;
  remember();
  const { nodes, edges } = get();
  const copies = new Map(ids.map((id) => [id, newId()]));
  const added = nodes
    .filter((node) => copies.has(node.id))
    .map((node): FlowNode => ({
      ...toFlowNode({
        id: copies.get(node.id)!,
        type: node.data.type,
        position: { x: node.position.x + 48, y: node.position.y + 48 },
        params: { ...node.data.params },
      }),
      selected: true,
    }));
  const links = edges
    .filter((edge) => copies.has(edge.target))
    .map((edge) =>
      toFlowEdge(
        {
          source: copies.get(edge.source) ?? edge.source,
          sourceHandle: edge.sourceHandle!,
          target: copies.get(edge.target)!,
          targetHandle: edge.targetHandle!,
        },
        edge.data!.kind,
      ),
    );
  set(
    withIssues({
      nodes: [...nodes.map((n) => (n.selected ? { ...n, selected: false } : n)), ...added],
      edges: [...edges, ...links],
    }),
  );
}

export function selectOnly(id: string | null): void {
  set({
    nodes: get().nodes.map((node) =>
      (node.selected ?? false) === (node.id === id) ? node : { ...node, selected: node.id === id },
    ),
  });
}

/* ── Live state from the server ──────────────────────────────────────────── */

const IDLE: NodeStateDTO = { status: 'idle', inputHash: null, outputs: null, error: null, job: null };

export function applyStates(incoming: NodeStates): void {
  const { states, previews } = get();
  const next: NodeStates = {};
  const seen = { ...previews };
  for (const [id, state] of Object.entries(incoming)) {
    const current = states[id];
    // A snapshot taken before the last socket event must not roll the job back.
    const outdated =
      current?.job &&
      current.job.id === state.job?.id &&
      current.status !== 'idle' &&
      isRegression(current.job.status, state.job.status);
    next[id] = outdated ? current : state;
    if (state.outputs) seen[id] = state.outputs;
  }
  set({ states: next, previews: seen });
}

export function applyJob(job: JobDTO): void {
  const { nodes, states, previews } = get();
  if (!nodes.some((node) => node.id === job.nodeId)) return;
  const current = states[job.nodeId]?.job;
  if (current) {
    if (current.id === job.id && isRegression(current.status, job.status)) return;
    if (current.id !== job.id && current.createdAt > job.createdAt) return;
  }
  const state: NodeStateDTO =
    job.status === 'canceled'
      ? { ...IDLE, job }
      : { status: job.status, inputHash: job.inputHash, outputs: job.outputs, error: job.error, job };
  set({
    states: { ...states, [job.nodeId]: state },
    ...(job.outputs ? { previews: { ...previews, [job.nodeId]: job.outputs } } : {}),
  });
}

export const applyAsset = (asset: AssetDTO) =>
  set(({ assets }) => ({ assets: { ...assets, [asset.id]: asset } }));

export const forgetAsset = (id: string) =>
  set(({ assets }) => ({
    assets: Object.fromEntries(Object.entries(assets).filter(([key]) => key !== id)),
  }));

export const setUpload = (id: string, percent: number | null) =>
  set(({ uploads }) => {
    const { [id]: _, ...rest } = uploads;
    return { uploads: percent === null ? rest : { ...rest, [id]: percent } };
  });
