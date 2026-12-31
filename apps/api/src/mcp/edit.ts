/**
 * Edits of a graph as an agent asks for them: by names of ports rather than handles, several in
 * one go, all or nothing. Pure: the registry has to know every node type beforehand.
 */
import {
  checkConnection, sourcePorts, targetPorts, topologicalOrder,
  type AnyNodeDefinition, type Folder, type Graph, type GraphEdge, type GraphNode,
} from '@remppeg/node-sdk';
import { OUTPUT_TYPE, registry } from '@remppeg/nodes';
import { z } from 'zod';

/** A message for the agent: what was wrong and, where possible, what would be right. */
export class EditError extends Error {
  override readonly name = 'EditError';
}

const nodeId = z
  .string()
  .regex(/^[A-Za-z0-9_-]{1,32}$/, 'Node id: latin letters, digits, _ and -, up to 32 characters');
const params = z.record(z.string(), z.unknown());
const position = z.object({ x: z.number(), y: z.number() });
const port = z.string().min(1).max(300);

export const operationSchema = z.discriminatedUnion('op', [
  z.object({
    op: z.literal('add_node'),
    type: z.string().describe('Node type from list_node_types, e.g. video.trim or project:<id> for a component'),
    id: nodeId.optional().describe('Your own id, so that later operations of this call can refer to the node'),
    params: params.optional(),
    position: position.optional().describe('Canvas position; left out, the node is placed next to what feeds it'),
  }),
  z.object({ op: z.literal('set_params'), node: z.string(), params: params.describe('Only the params to change') }),
  z.object({ op: z.literal('remove_node'), node: z.string() }),
  z.object({
    op: z.literal('connect'),
    from: port.describe('"nodeId.output", or just "nodeId" when the node has one output'),
    to: port.describe('"nodeId.input" (or "nodeId.param" for a connectable param). Replaces what was linked there'),
  }),
  z.object({ op: z.literal('disconnect'), to: port.describe('"nodeId.input" whose link is removed') }),
  z.object({ op: z.literal('move'), node: z.string(), position }),
  z.object({ op: z.literal('group'), name: z.string().min(1).max(80), nodes: z.array(z.string()).min(1).max(500) }),
  z.object({ op: z.literal('ungroup'), folder: z.string().describe('Folder id or name') }),
  z.object({ op: z.literal('arrange') }).describe('Lays out all nodes from left to right along the links'),
]);
export type Operation = z.infer<typeof operationSchema>;

export const newId = () => crypto.getRandomValues(new Uint32Array(1))[0]!.toString(16).padStart(8, '0');

export const edgeId = ({ source, sourceHandle, target, targetHandle }: Omit<GraphEdge, 'id'>) =>
  `${source}:${sourceHandle}→${target}:${targetHandle}`;

export const portName = (handle: string) => handle.slice(handle.indexOf(':') + 1);

export function findNode(graph: Graph, id: string): GraphNode {
  const node = graph.nodes.find((candidate) => candidate.id === id);
  if (node) return node;
  const known = graph.nodes.map((n) => n.id).join(', ') || 'none';
  throw new EditError(`No node "${id}". Nodes of the project: ${known}`);
}

export function definitionOf(node: Pick<GraphNode, 'type' | 'params'>): AnyNodeDefinition {
  const definition = registry.of(node);
  if (!definition) throw new EditError(`Unknown node type "${node.type}". See list_node_types`);
  return definition;
}

const listed = (names: readonly string[]) => names.join(', ') || 'none';

function splitPort(text: string): [string, string | null] {
  const at = text.indexOf('.');
  return at < 0 ? [text, null] : [text.slice(0, at), text.slice(at + 1)];
}

export function sourceEnd(graph: Graph, from: string): { source: string; sourceHandle: string } {
  const [id, name] = splitPort(from);
  const node = findNode(graph, id);
  if (node.type === OUTPUT_TYPE) throw new EditError('Output Response has no outputs inside its own project');
  const ports = sourcePorts(definitionOf(node));
  const found = name === null ? (ports.length === 1 ? ports[0] : undefined) : ports.find((p) => p.name === name);
  if (!found) {
    const what = name === null ? 'has several outputs or none, name one as "node.output"' : `has no output "${name}"`;
    throw new EditError(`Node "${id}" ${what}. Its outputs: ${listed(ports.map((p) => p.name))}`);
  }
  return { source: id, sourceHandle: found.handle };
}

export function targetEnd(graph: Graph, to: string): { target: string; targetHandle: string } {
  const [id, name] = splitPort(to);
  const ports = targetPorts(definitionOf(findNode(graph, id)));
  const found = name === null ? (ports.length === 1 ? ports[0] : undefined) : ports.find((p) => p.name === name);
  if (!found) {
    const what = name === null ? 'has several inputs or none, name one as "node.input"' : `has no input "${name}"`;
    throw new EditError(`Node "${id}" ${what}. Its inputs: ${listed(ports.map((p) => p.name))}`);
  }
  return { target: id, targetHandle: found.handle };
}

/** Rejects a param the node does not have and a value its schema does not take. */
function checkParams(node: GraphNode, changed: Record<string, unknown>): void {
  // Fields first: they decide which other params a project's doors have.
  const definition = definitionOf({ type: node.type, params: { ...node.params, ...changed } });
  for (const [name, value] of Object.entries(changed)) {
    const param = definition.params[name];
    if (!param) throw new EditError(`Node "${node.id}" (${node.type}) has no param "${name}". Its params: ${listed(Object.keys(definition.params))}`);
    const parsed = param.schema.safeParse(value);
    if (!parsed.success) {
      throw new EditError(`Node "${node.id}", param "${name}": ${parsed.error.issues[0]?.message ?? 'invalid value'}. See describe_node for ${node.type}`);
    }
  }
}

/** Without the links whose ports are gone or whose kinds no longer fit, after a change of fields. */
function sound(graph: Graph, id: string): Graph {
  const edges = graph.edges.filter((edge) => {
    if (edge.source !== id && edge.target !== id) return true;
    return checkConnection(registry, { nodes: graph.nodes, edges: [] }, edge).ok;
  });
  return { ...graph, edges };
}

function withFolders(graph: Graph, folders: Folder[]): Graph {
  const { folders: _, ...rest } = graph;
  return folders.length > 0 ? { ...rest, folders } : rest;
}

/** Nodes taken out of their folders; a folder left empty is gone. */
export function leaveFolders(folders: readonly Folder[], nodes: ReadonlySet<string>): Folder[] {
  return folders.flatMap((folder) => {
    const left = folder.nodes.filter((id) => !nodes.has(id));
    return left.length > 0 ? [{ ...folder, nodes: left }] : [];
  });
}

/* ── Layout ──────────────────────────────────────────────────────────────── */

/** A card is 280 wide, and with a preview, a few params and ports well over 400 high. */
const COLUMN = 360;
const ROW = 480;

/** Puts each of `ids` to the right of what feeds it, below whatever already lies there. */
export function place(graph: Graph, ids: ReadonlySet<string>): Graph {
  if (ids.size === 0) return graph;
  const at = new Map(graph.nodes.filter((node) => !ids.has(node.id)).map((node) => [node.id, node.position]));
  const taken = (x: number, y: number) =>
    [...at.values()].some((other) => Math.abs(other.x - x) < COLUMN - 40 && Math.abs(other.y - y) < ROW - 40);
  for (const node of topologicalOrder(graph)) {
    if (!ids.has(node.id)) continue;
    const feeds = graph.edges.filter((edge) => edge.target === node.id).flatMap((edge) => at.get(edge.source) ?? []);
    const x = feeds.length > 0 ? Math.max(...feeds.map((p) => p.x)) + COLUMN : 0;
    let y = feeds.length > 0 ? Math.min(...feeds.map((p) => p.y)) : 0;
    while (taken(x, y)) y += ROW;
    at.set(node.id, { x, y });
  }
  return { ...graph, nodes: graph.nodes.map((node) => ({ ...node, position: at.get(node.id)! })) };
}

/* ── Operations ──────────────────────────────────────────────────────────── */

function apply(graph: Graph, operation: Operation, unplaced: Set<string>): Graph {
  switch (operation.op) {
    case 'add_node': {
      const id = operation.id ?? newId();
      if (graph.nodes.some((node) => node.id === id)) throw new EditError(`A node "${id}" already exists`);
      const base = registry.get(operation.type);
      if (!base) throw new EditError(`Unknown node type "${operation.type}". See list_node_types`);
      const node: GraphNode = {
        id,
        type: operation.type,
        position: operation.position ?? { x: 0, y: 0 },
        params: { ...base.defaults, ...operation.params },
      };
      checkParams(node, operation.params ?? {});
      if (!operation.position) unplaced.add(id);
      return { ...graph, nodes: [...graph.nodes, node] };
    }
    case 'set_params': {
      const node = findNode(graph, operation.node);
      checkParams(node, operation.params);
      const next = { ...node, params: { ...node.params, ...operation.params } };
      return sound({ ...graph, nodes: graph.nodes.map((other) => (other === node ? next : other)) }, node.id);
    }
    case 'remove_node': {
      const { id } = findNode(graph, operation.node);
      unplaced.delete(id);
      return withFolders(
        {
          ...graph,
          nodes: graph.nodes.filter((node) => node.id !== id),
          edges: graph.edges.filter((edge) => edge.source !== id && edge.target !== id),
        },
        leaveFolders(graph.folders ?? [], new Set([id])),
      );
    }
    case 'connect': {
      const link = { ...sourceEnd(graph, operation.from), ...targetEnd(graph, operation.to) };
      const rest = graph.edges.filter((edge) => edge.target !== link.target || edge.targetHandle !== link.targetHandle);
      const check = checkConnection(registry, { nodes: graph.nodes, edges: rest }, link);
      if (!check.ok) {
        const adapters = check.mismatch ? registry.adapters(check.mismatch.from, check.mismatch.to).map((a) => a.id) : [];
        throw new EditError(`${operation.from} → ${operation.to}: ${check.reason}${adapters.length > 0 ? `. Adapter nodes that fit: ${adapters.join(', ')}` : ''}`);
      }
      return { ...graph, edges: [...rest, { id: edgeId(link), ...link }] };
    }
    case 'disconnect': {
      const end = targetEnd(graph, operation.to);
      const edges = graph.edges.filter((edge) => edge.target !== end.target || edge.targetHandle !== end.targetHandle);
      if (edges.length === graph.edges.length) throw new EditError(`Nothing is linked to ${operation.to}`);
      return { ...graph, edges };
    }
    case 'move': {
      const node = findNode(graph, operation.node);
      unplaced.delete(node.id);
      return { ...graph, nodes: graph.nodes.map((other) => (other === node ? { ...node, position: operation.position } : other)) };
    }
    case 'group': {
      operation.nodes.forEach((id) => findNode(graph, id));
      const members = [...new Set(operation.nodes)];
      const folders = leaveFolders(graph.folders ?? [], new Set(members));
      return withFolders(graph, [...folders, { id: newId(), name: operation.name, collapsed: false, nodes: members }]);
    }
    case 'ungroup': {
      const folders = graph.folders ?? [];
      const left = folders.filter((folder) => folder.id !== operation.folder && folder.name !== operation.folder);
      if (left.length === folders.length) throw new EditError(`No folder "${operation.folder}"`);
      return withFolders(graph, left);
    }
    case 'arrange': {
      graph.nodes.forEach((node) => unplaced.add(node.id));
      return graph;
    }
  }
}

/** All operations in order, or an error that says which one failed and why. */
export function editGraph(graph: Graph, operations: readonly Operation[]): Graph {
  const unplaced = new Set<string>();
  const edited = operations.reduce((current, operation, i) => {
    try {
      return apply(current, operation, unplaced);
    } catch (error) {
      if (!(error instanceof EditError)) throw error;
      throw new EditError(`Operation ${i + 1} (${operation.op}): ${error.message}. Nothing was changed`);
    }
  }, graph);
  return place(edited, unplaced);
}
