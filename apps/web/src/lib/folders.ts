import {
  sourcePorts, targetPorts, visibleOutputs, type Folder, type PortKind,
} from '@remppeg/node-sdk';
import { OUTPUT_TYPE, registry } from '@remppeg/nodes';
import type { Node, XYPosition } from '@xyflow/react';
import type { FlowEdge, FlowNode } from '../store/editor.ts';

/**
 * Folders of nodes. The graph keeps only who is in which one: where a folder lies, how big it is
 * and what sticks out of it are worked out from its nodes, so a folder is never out of step.
 */

export interface FolderPort {
  /** Carries the real node and port, see `real`. */
  handle: string;
  kind: PortKind;
  accepts: readonly PortKind[];
  label: string;
  linked: boolean;
}

export type FolderNode = Node<{
  name: string;
  collapsed: boolean;
  members: string[];
  inputs: FolderPort[];
  outputs: FolderPort[];
  width: number;
  height: number;
}, 'folder'>;

export type Size = { width: number; height: number };

const PAD = 24;
const HEADER = 56;
/** For a node that has not been measured yet. */
const UNKNOWN: Size = { width: 280, height: 220 };

/** Every node is in one folder at most, and a folder without nodes is gone. */
export function grouped(folders: readonly Folder[], id: string, name: string, nodes: readonly string[]): Folder[] {
  return [...without(folders, nodes), { id, name, collapsed: false, nodes: [...nodes] }];
}

export function without(folders: readonly Folder[], nodes: Iterable<string>): Folder[] {
  const gone = new Set(nodes);
  return folders.flatMap((folder) => {
    const left = folder.nodes.filter((node) => !gone.has(node));
    if (left.length === folder.nodes.length) return [folder];
    return left.length > 0 ? [{ ...folder, nodes: left }] : [];
  });
}

export const hiddenNodes = (folders: readonly Folder[]) =>
  new Set(folders.flatMap((folder) => (folder.collapsed ? folder.nodes : [])));

/** Top left corner of a folder: the same whether it is open or collapsed, so it does not jump. */
function origin(members: readonly FlowNode[]): XYPosition {
  return {
    x: Math.min(...members.map((node) => node.position.x)) - PAD,
    y: Math.min(...members.map((node) => node.position.y)) - HEADER,
  };
}

export function folderOrigin(folder: Folder, nodes: readonly FlowNode[]): XYPosition | null {
  const inside = new Set(folder.nodes);
  const members = nodes.filter((node) => inside.has(node.id));
  return members.length > 0 ? origin(members) : null;
}

const PROXY = '~';
const proxy = (node: string, handle: string) => `${node}${PROXY}${handle}`;

/** A link that ends at a port of a collapsed folder, as a link to the node that owns the port. */
export function real<T extends { source: string | null; target: string | null; sourceHandle?: string | null | undefined; targetHandle?: string | null | undefined }>(
  link: T,
): T {
  const [source, sourceHandle] = realEnd(link.source, link.sourceHandle);
  const [target, targetHandle] = realEnd(link.target, link.targetHandle);
  return { ...link, source, sourceHandle, target, targetHandle };
}

export function realEnd<N extends string | null, H extends string | null | undefined>(node: N, handle: H): [N, H] {
  const at = handle?.lastIndexOf(PROXY) ?? -1;
  return at < 0 ? [node, handle] : [handle!.slice(0, at) as N, handle!.slice(at + 1) as H];
}

/** What a collapsed folder offers: its links with the outside, inputs it still needs, its results. */
function portsOf(members: readonly FlowNode[], edges: readonly FlowEdge[]): Pick<FolderNode['data'], 'inputs' | 'outputs'> {
  const inside = new Set(members.map((node) => node.id));
  const fed = new Map<string, boolean>();
  const read = new Set<string>();
  const reading = new Set<string>();
  for (const edge of edges) {
    if (inside.has(edge.target)) fed.set(proxy(edge.target, edge.targetHandle!), !inside.has(edge.source));
    if (inside.has(edge.source)) {
      reading.add(edge.source);
      if (!inside.has(edge.target)) read.add(proxy(edge.source, edge.sourceHandle!));
    }
  }

  const inputs: FolderPort[] = [];
  const outputs: FolderPort[] = [];
  const ordered = [...members].sort((a, b) => a.position.y - b.position.y || a.position.x - b.position.x);
  for (const node of ordered) {
    const definition = registry.of({ type: node.data.type, params: node.data.params });
    if (!definition) continue;
    const label = (port: string) => `${definition.meta.title}: ${port}`;
    for (const port of targetPorts(definition)) {
      const handle = proxy(node.id, port.handle);
      const outside = fed.get(handle);
      if (outside === true || (outside === undefined && !port.optional)) {
        inputs.push({ handle, kind: port.kind, accepts: port.accepts, label: label(port.label), linked: outside === true });
      }
    }
    const results = new Set(
      // Nothing inside reads this node, so what it makes is what the folder makes.
      reading.has(node.id) || node.data.type === OUTPUT_TYPE
        ? []
        : visibleOutputs(sourcePorts(definition), [], [], { ...definition.defaults, ...node.data.params }).map((port) => port.handle),
    );
    for (const port of sourcePorts(definition)) {
      const handle = proxy(node.id, port.handle);
      if (read.has(handle) || results.has(port.handle)) {
        outputs.push({ handle, kind: port.kind, accepts: [port.kind], label: label(port.label), linked: read.has(handle) });
      }
    }
  }
  return { inputs: brief(inputs), outputs: brief(outputs) };
}

/** The node is named only where the name of the port alone would not tell which one it is. */
function brief(ports: FolderPort[]): FolderPort[] {
  const port = (label: string) => label.slice(label.indexOf(': ') + 2);
  const times = new Map<string, number>();
  for (const { label } of ports) times.set(port(label), (times.get(port(label)) ?? 0) + 1);
  return ports.map((found) => (times.get(port(found.label)) === 1 ? { ...found, label: port(found.label) } : found));
}

/** What the canvas shows: frames behind open folders, one card in place of each collapsed one. */
export function folderView(
  nodes: FlowNode[],
  edges: FlowEdge[],
  folders: readonly Folder[],
  sizes: Readonly<Record<string, Size>>,
): { nodes: (FlowNode | FolderNode)[]; edges: FlowEdge[] } {
  if (folders.length === 0) return { nodes, edges };
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const cards: FolderNode[] = [];
  const swallowed = new Map<string, string>();

  for (const folder of folders) {
    const members = folder.nodes.flatMap((id) => byId.get(id) ?? []);
    if (members.length === 0) continue;
    const position = origin(members);
    const common = {
      id: folder.id,
      type: 'folder' as const,
      position,
      dragHandle: '.node-drag',
      selectable: false,
      connectable: folder.collapsed,
      deletable: false,
      focusable: false,
    };
    const data = { name: folder.name, collapsed: folder.collapsed, members: members.map((node) => node.id) };
    if (folder.collapsed) {
      for (const node of members) swallowed.set(node.id, folder.id);
      const measured = sizes[folder.id];
      cards.push({
        ...common,
        ...(measured ? { measured } : {}),
        data: { ...data, ...portsOf(members, edges), width: 0, height: 0 },
      });
    } else {
      const size = (node: FlowNode) => ({ ...UNKNOWN, ...node.measured });
      const width = Math.max(...members.map((node) => node.position.x + size(node).width)) + PAD - position.x;
      const height = Math.max(...members.map((node) => node.position.y + size(node).height)) + PAD - position.y;
      cards.push({
        ...common,
        className: 'folder-frame',
        zIndex: -1,
        width,
        height,
        measured: { width, height },
        data: { ...data, inputs: [], outputs: [], width, height },
      });
    }
  }

  return {
    nodes: [...cards, ...nodes.filter((node) => !swallowed.has(node.id))],
    edges: edges.flatMap((edge) => {
      const from = swallowed.get(edge.source);
      const to = swallowed.get(edge.target);
      if (!from && !to) return [edge];
      if (from === to) return [];
      return [{
        ...edge,
        ...(from ? { source: from, sourceHandle: proxy(edge.source, edge.sourceHandle!) } : {}),
        ...(to ? { target: to, targetHandle: proxy(edge.target, edge.targetHandle!) } : {}),
      }];
    }),
  };
}
