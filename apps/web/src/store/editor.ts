import {
  checkConnection, nodeIssues, sourcePorts, targetPorts, withDescendants,
  type AnyNodeDefinition, type Folder, type Graph, type GraphNode, type PortKind,
} from '@remppeg/node-sdk';
import {
  CALL_PREFIX, callableDefinition, calledId, defineStored, fieldsOf, OUTPUT_TYPE, ownerOf, registry, testParam,
  type Callable, type StoredManifest,
} from '@remppeg/nodes';
import {
  isRegression, isTerminal,
  type AssetDTO, type CharacterDTO, type JobDTO, type KeyAccountDTO, type NodeStateDTO, type NodeStates, type OutputsDTO,
} from '@remppeg/protocol';
import type { Edge, EdgeChangeset, Node, NodeChangeset, XYPosition } from '@xyflow/react';
import { create } from 'zustand';
import { grouped, hiddenNodes, realEnd, without, type Size } from '../lib/folders.ts';

export type FlowNode = Node<{ type: string; params: Record<string, unknown> }, 'card'>;
export type FlowEdge = Edge<{ kind: PortKind }, 'port'>;

export interface Link {
  source: string;
  sourceHandle: string;
  target: string;
  targetHandle: string;
}

interface Drawing {
  nodes: FlowNode[];
  edges: FlowEdge[];
}
interface Snapshot extends Drawing {
  folders: Folder[];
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
  /** Made in the character editor, the same for every project. */
  characters: CharacterDTO[];
  /** How big the cards of collapsed folders turned out. */
  folderSizes: Record<string, Size>;
  past: Snapshot[];
  future: Snapshot[];
}

export const useEditor = create<EditorState>(() => ({
  nodes: [],
  edges: [],
  folders: [],
  folderSizes: {},
  issues: {},
  states: {},
  previews: {},
  assets: {},
  uploads: {},
  definitions: registry.all,
  accounts: [],
  characters: [],
  past: [],
  future: [],
}));

const { getState: get, setState: set } = useEditor;

/** Follows the registry, which grows while the editor is open. */
export const useDefinition = (type: string | undefined, params?: Record<string, unknown>) =>
  useEditor(() => (type ? registry.of({ type, ...(params ? { params } : {}) }) : undefined));

export const definitionOf = (node: FlowNode | undefined) =>
  node && registry.of({ type: node.data.type, params: node.data.params });

/** The projects that may be called from the open one; the registry also knows the others. */
let offered = new Set<string>();
const catalog = () => registry.all.filter((definition) => !definition.id.startsWith(CALL_PREFIX) || offered.has(definition.id));

export function learnCallables(callables: readonly Callable[], current: string, used: readonly string[]): void {
  for (const callable of callables) registry.add(callableDefinition(callable));
  const known = new Set(callables.map((callable) => `${CALL_PREFIX}${callable.projectId}`));
  for (const type of used) {
    const projectId = calledId(type);
    // Kept as a node without ports: a type nobody knows would be dropped from the graph.
    if (projectId && !known.has(type)) registry.add(callableDefinition({ projectId, name: 'Проект удалён', inputs: [], outputs: [] }));
  }
  offered = new Set(
    callables
      .filter((callable) => callable.projectId !== current && callable.outputs.length > 0)
      .map((callable) => `${CALL_PREFIX}${callable.projectId}`),
  );
  set({ definitions: catalog() });
}

export function learnModels(manifests: readonly StoredManifest[]): void {
  for (const manifest of manifests) {
    try {
      registry.add(defineStored(manifest));
    } catch (error) {
      console.warn(`${manifest.type} cannot be a node`, error);
    }
  }
  set({ definitions: catalog() });
}

const linked = new WeakMap<FlowEdge[], Map<string, string>>();
/**
 * The linked handles of every node, joined. Worked out once per set of edges: every card asks on
 * every change of the store, and each of them going through all the edges made dragging lag.
 */
export function linksOf(edges: FlowEdge[]): Map<string, string> {
  let found = linked.get(edges);
  if (found) return found;
  const lists = new Map<string, string[]>();
  const add = (node: string, handle: string) => {
    const list = lists.get(node);
    if (list) list.push(handle);
    else lists.set(node, [handle]);
  };
  for (const edge of edges) {
    add(edge.source, edge.sourceHandle!);
    add(edge.target, edge.targetHandle!);
  }
  found = new Map([...lists].map(([node, handles]) => [node, handles.join('|')]));
  linked.set(edges, found);
  return found;
}

/* ── Graph ⇄ canvas ──────────────────────────────────────────────────────── */

export const toGraph = ({ nodes, edges, folders }: Drawing & { folders?: Folder[] }): Graph => ({
  version: 1,
  ...(folders?.length ? { folders } : {}),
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

const outputKind = (node: GraphNode, handle: string): PortKind =>
  sourcePorts(registry.of(node)!).find((port) => port.handle === handle)?.kind ?? 'video';

/** Issues depend on structure and params, never on positions, so dragging skips this. */
function withIssues<T extends Drawing>(snapshot: T): T & Pick<EditorState, 'issues'> {
  const graph = toGraph(snapshot);
  const issues: Record<string, string[]> = {};
  for (const node of graph.nodes) {
    const found = nodeIssues(registry, graph, node);
    if (found.length > 0) issues[node.id] = found.map((issue) => issue.message);
  }
  return { ...snapshot, issues };
}

/** A stored graph as the canvas holds it: without nodes of unknown types and links to nowhere. */
function drawn(graph: Graph): Snapshot {
  const byId = new Map(graph.nodes.map((node) => [node.id, node]));
  const nodes = graph.nodes.filter((node) => registry.get(node.type)).map(toFlowNode);
  const known = new Set(nodes.map((node) => node.id));
  const edges = graph.edges
    .filter((edge) => known.has(edge.source) && known.has(edge.target))
    .map((edge) => toFlowEdge(edge, outputKind(byId.get(edge.source)!, edge.sourceHandle)));
  const folders = without(graph.folders ?? [], (graph.folders ?? []).flatMap((folder) => folder.nodes.filter((id) => !known.has(id))));
  return { nodes, edges, folders };
}

export function loadGraph(graph: Graph, assets: AssetDTO[], states: NodeStates): void {
  set({
    ...withIssues(drawn(graph)),
    folderSizes: {},
    assets: Object.fromEntries(assets.map((asset) => [asset.id, asset])),
    states: {},
    previews: {},
    uploads: {},
    past: [],
    future: [],
  });
  applyStates(states);
}

/**
 * The graph after somebody else changed it. Unlike a load, it keeps the selection, the results
 * and the history, so that the change can be undone like one of one's own.
 */
export function applyGraph(graph: Graph): void {
  const next = drawn(graph);
  const before = new Map(get().nodes.map((node) => [node.id, node]));
  remember();
  set(
    withIssues({
      ...next,
      nodes: next.nodes.map((node) => {
        const old = before.get(node.id);
        return old ? { ...old, position: node.position, data: node.data } : node;
      }),
    }),
  );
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
  const { nodes, edges, folders, past } = get();
  set({ past: [...past.slice(-99), { nodes, edges, folders }], future: [] });
}

function travel(from: 'past' | 'future', to: 'past' | 'future'): void {
  const state = get();
  const target = state[from].at(-1);
  if (!target) return;
  lastKey = '';
  set({
    ...withIssues(target),
    [from]: state[from].slice(0, -1),
    [to]: [...state[to], { nodes: state.nodes, edges: state.edges, folders: state.folders }],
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
  const { nodes, edges, folders } = get();
  const next = changes.applyTo(nodes);
  if (next.length === nodes.length) return set({ nodes: next });
  const left = new Set(next.map((node) => node.id));
  set({
    ...withIssues({ nodes: next, edges }),
    folders: without(folders, nodes.filter((node) => !left.has(node.id)).map((node) => node.id)),
  });
}

/* ── Folders ─────────────────────────────────────────────────────────────── */

const editFolder = (id: string, change: (folder: Folder) => Folder) =>
  set({ folders: get().folders.map((folder) => (folder.id === id ? change(folder) : folder)) });

const deselect = (ids: readonly string[]) => {
  const chosen = new Set(ids);
  set({ nodes: get().nodes.map((node) => (node.selected && chosen.has(node.id) ? { ...node, selected: false } : node)) });
};

export function selectedNodes(): string[] {
  return get().nodes.filter((node) => node.selected).map((node) => node.id);
}

export function groupNodes(ids: string[]): void {
  if (ids.length === 0) return;
  remember();
  const { folders } = get();
  const taken = new Set(folders.map((folder) => folder.name));
  let number = 1;
  while (taken.has(`Папка ${number}`)) number += 1;
  set({ folders: grouped(folders, newId(), `Папка ${number}`, ids) });
}

export function addToFolder(id: string, ids: string[]): void {
  const folder = get().folders.find((candidate) => candidate.id === id);
  if (!folder || ids.length === 0) return;
  remember();
  const nodes = [...new Set([...folder.nodes, ...ids])];
  set({ folders: without(get().folders, ids.filter((node) => !folder.nodes.includes(node))) });
  editFolder(id, (current) => ({ ...current, nodes }));
  if (folder.collapsed) deselect(ids);
}

export function takeOut(ids: string[]): void {
  remember();
  set({ folders: without(get().folders, ids) });
}

/** Opens up every folder that has a selected node. */
export function ungroupSelected(): void {
  const chosen = new Set(selectedNodes());
  const { folders } = get();
  const left = folders.filter((folder) => !folder.nodes.some((node) => chosen.has(node)));
  if (left.length === folders.length) return;
  remember();
  set({ folders: left });
}

export function ungroup(id: string): void {
  remember();
  set({ folders: get().folders.filter((folder) => folder.id !== id) });
}

export function renameFolder(id: string, name: string): void {
  const next = name.trim().slice(0, 80);
  if (!next || get().folders.find((folder) => folder.id === id)?.name === next) return;
  remember();
  editFolder(id, (folder) => ({ ...folder, name: next }));
}

export function toggleFolder(id: string): void {
  const folder = get().folders.find((candidate) => candidate.id === id);
  if (!folder) return;
  remember();
  editFolder(id, (current) => ({ ...current, collapsed: !current.collapsed }));
  // What is out of sight must not be deleted or copied by a key press.
  if (!folder.collapsed) deselect(folder.nodes);
}

export function moveNodes(ids: readonly string[], delta: XYPosition): void {
  const moved = new Set(ids);
  set({
    nodes: get().nodes.map((node) =>
      moved.has(node.id)
        ? { ...node, position: { x: node.position.x + delta.x, y: node.position.y + delta.y } }
        : node,
    ),
  });
}

export function sizeFolder(id: string, size: Size): void {
  const known = get().folderSizes[id];
  if (known?.width === size.width && known.height === size.height) return;
  set({ folderSizes: { ...get().folderSizes, [id]: size } });
}

export function selectAll(): void {
  const { nodes, folders } = get();
  const hidden = hiddenNodes(folders);
  set({ nodes: nodes.map((node) => ({ ...node, selected: !hidden.has(node.id) })) });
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
  // Where an account is optional nothing is picked: paying is the user's choice.
  const account = payer?.type === 'account' && !payer.optional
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

export function canConnect(wanted: Parameters<typeof checkConnection>[2]) {
  const { nodes, edges } = get();
  const [source, sourceHandle] = realEnd(wanted.source, wanted.sourceHandle);
  const [target, targetHandle] = realEnd(wanted.target, wanted.targetHandle);
  const link = { source, sourceHandle, target, targetHandle };
  // It has outputs only for whoever calls the project.
  if (nodes.find((node) => node.id === source)?.data.type === OUTPUT_TYPE) {
    return { ok: false as const, reason: 'У Output Response нет выходов' };
  }
  return checkConnection(
    registry,
    {
      nodes: nodes.map((node) => ({ id: node.id, type: node.data.type, params: node.data.params })),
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
  const definition = definitionOf(nodes.find((node) => node.id === nodeId));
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

/** The ports of a node follow its fields: a renamed field keeps its links, a lost one loses them. */
function setFields(nodeId: string, value: unknown): void {
  const { nodes, edges } = get();
  const node = nodes.find((candidate) => candidate.id === nodeId)!;
  const before = fieldsOf(node.data.params);
  const after = fieldsOf({ fields: value });
  const renamed = new Map(
    before.length === after.length
      ? before.flatMap((field, i) => (field.name === after[i]!.name ? [] : [[field.name, after[i]!.name] as const]))
      : [],
  );
  const params: Record<string, unknown> = { ...node.data.params, fields: value };
  for (const field of before) {
    const name = renamed.get(field.name) ?? field.name;
    const kept = after.find((candidate) => candidate.name === name)?.kind === field.kind;
    const test = params[testParam(field.name)];
    delete params[testParam(field.name)];
    if (kept && test !== undefined) params[testParam(name)] = test;
  }
  const next = nodes.map((other) => (other === node ? { ...node, data: { ...node.data, params } } : other));
  const rename = (handle: string) => {
    const [scope, name] = handle.split(':', 2) as [string, string];
    return `${scope}:${renamed.get(name) ?? name}`;
  };
  const described = next.map((other) => ({ id: other.id, type: other.data.type, params: other.data.params }));
  const links = edges.flatMap((edge) => {
    if (edge.source !== nodeId && edge.target !== nodeId) return [edge];
    const link = {
      source: edge.source,
      sourceHandle: edge.source === nodeId ? rename(edge.sourceHandle!) : edge.sourceHandle!,
      target: edge.target,
      targetHandle: edge.target === nodeId ? rename(edge.targetHandle!) : edge.targetHandle!,
    };
    const check = checkConnection(registry, { nodes: described, edges: [] }, link);
    return check.ok ? [toFlowEdge(link, check.kind)] : [];
  });
  set(withIssues({ nodes: next, edges: links }));
  invalidate([nodeId, ...edges.filter((edge) => edge.source === nodeId).map((edge) => edge.target)]);
}

export function setParam(nodeId: string, name: string, value: unknown): void {
  remember(`${nodeId}.${name}`);
  if (definitionOf(get().nodes.find((node) => node.id === nodeId))?.params[name]?.control.type === 'fields') {
    return setFields(nodeId, value);
  }
  const { nodes, edges } = get();
  // An account belongs to one service: choosing another service chooses again who pays.
  const payer = registry.get(nodes.find((node) => node.id === nodeId)?.data.type ?? '')?.params.account?.control;
  const moved = payer?.type === 'account' && typeof payer.provider !== 'string' && payer.provider.from === name;
  // A list that depends on this choice starts over with its first option.
  const followers = Object.entries(definitionOf(nodes.find((node) => node.id === nodeId))?.params ?? {}).flatMap(([other, { control }]) => {
    if (control.type !== 'select' || control.filterBy !== name) return [];
    const first = control.options.find((option) => option.when === value);
    return first ? [[other, first.value] as const] : [];
  });
  const changes = { [name]: value, ...Object.fromEntries(followers), ...(moved ? { account: defaultAccount(String(value)) } : {}) };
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
  set({
    ...withIssues({
      nodes: nodes.filter((node) => !gone.has(node.id)),
      edges: edges.filter((edge) => !gone.has(edge.source) && !gone.has(edge.target)),
    }),
    folders: without(get().folders, gone),
  });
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
  // A folder copied whole is a folder again.
  const { folders } = get();
  const repeated = folders
    .filter((folder) => folder.nodes.every((id) => copies.has(id)))
    .map((folder) => ({ ...folder, id: newId(), nodes: folder.nodes.map((id) => copies.get(id)!) }));
  const tucked = hiddenNodes(repeated);
  set({
    ...withIssues({
      nodes: [
        ...nodes.map((n) => (n.selected ? { ...n, selected: false } : n)),
        ...added.map((node) => (tucked.has(node.id) ? { ...node, selected: false } : node)),
      ],
      edges: [...edges, ...links],
    }),
    folders: [...folders, ...repeated],
  });
}

export function selectOnly(id: string | null): void {
  const { folders } = get();
  set({
    folders: folders.some((folder) => folder.collapsed && folder.nodes.includes(id ?? ''))
      ? folders.map((folder) => (folder.nodes.includes(id!) ? { ...folder, collapsed: false } : folder))
      : folders,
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

/** A node of a called project is at work: the node that calls it shows that. */
function applyInnerJob(owner: string, job: JobDTO): void {
  const { nodes, states } = get();
  if (!nodes.some((node) => node.id === owner)) return;
  if (job.status !== 'processing' && job.status !== 'error') return;
  const state: NodeStateDTO = {
    ...(states[owner] ?? IDLE),
    status: job.status,
    error: job.status === 'error' ? `Внутри проекта: ${job.error}` : null,
    job: { ...job, nodeId: owner },
  };
  set({ states: { ...states, [owner]: state } });
}

export function applyJob(job: JobDTO): void {
  const owner = ownerOf(job.nodeId);
  if (owner !== job.nodeId) return applyInnerJob(owner, job);
  const { nodes, states, previews } = get();
  // A failure inside a called project cancels the job of the call, which would hide the reason.
  const shown = states[job.nodeId]?.job;
  if (shown?.status === 'error' && shown.id !== job.id && shown.runId === job.runId && job.status === 'canceled') return;
  if (!nodes.some((node) => node.id === job.nodeId)) return;
  const current = states[job.nodeId]?.job;
  if (current) {
    if (current.id === job.id && isRegression(current.status, job.status)) return;
    if (current.id !== job.id && current.createdAt > job.createdAt) return;
  }
  const state: NodeStateDTO =
    job.status === 'canceled'
      ? { ...IDLE, job }
      : { status: job.status, inputHash: job.inputHash, outputs: job.outputs, error: job.error, job, draft: job.draft };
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
