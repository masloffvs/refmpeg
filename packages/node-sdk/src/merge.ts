import type { Folder, Graph, GraphEdge, GraphNode } from './graph.ts';
import { canonicalJson } from './json.ts';

/**
 * A graph can be edited from two places at once: by a person on the canvas and by an agent over
 * MCP. A save says which graph it started from, and when that is no longer the stored one, the
 * two sets of changes are put together here instead of one of them overwriting the other.
 */

const same = (a: unknown, b: unknown) => canonicalJson(a) === canonicalJson(b);

/**
 * Which graph this is, equal for equal graphs however their keys are ordered. It only has to tell
 * one state of a project from the next, so a short non-cryptographic hash is enough (cyrb53).
 */
export function graphRevision(graph: Graph): string {
  const text = canonicalJson(graph);
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    a = Math.imul(a ^ code, 2654435761);
    b = Math.imul(b ^ code, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
}

/** Whether a change of one side can be told from "nothing happened". */
function pick<T>(base: unknown, mine: T, theirs: T): T {
  return same(mine, base) ? theirs : mine;
}

/** A node changed on both sides is put together field by field and param by param. */
function mergeNode(base: GraphNode | undefined, mine: GraphNode, theirs: GraphNode): GraphNode {
  const names = new Set([...Object.keys(mine.params), ...Object.keys(theirs.params)]);
  const params = Object.fromEntries(
    [...names].flatMap((name) => {
      const value = pick(base?.params[name], mine.params[name], theirs.params[name]);
      return value === undefined ? [] : [[name, value]];
    }),
  );
  return {
    id: mine.id,
    type: pick(base?.type, mine.type, theirs.type),
    position: pick(base?.position, mine.position, theirs.position),
    params,
  };
}

function mergeById<T extends { id: string }>(
  base: readonly T[],
  mine: readonly T[],
  theirs: readonly T[],
  both: (base: T | undefined, mine: T, theirs: T) => T = (b, m, t) => pick<T>(b, m, t),
): T[] {
  const index = (list: readonly T[]) => new Map(list.map((item) => [item.id, item]));
  const [was, ours, other] = [index(base), index(mine), index(theirs)];
  const ids = new Set([...theirs, ...mine].map((item) => item.id));
  return [...ids].flatMap((id) => {
    const [b, m, t] = [was.get(id), ours.get(id), other.get(id)];
    if (m && t) return [same(m, b) ? t : same(t, b) ? m : both(b, m, t)];
    // Only one side has it: it was added there, or removed by the other one.
    return b ? [] : [(m ?? t)!];
  });
}

export function mergeGraphs(base: Graph, mine: Graph, theirs: Graph): Graph {
  const nodes = mergeById(base.nodes, mine.nodes, theirs.nodes, mergeNode);
  const known = new Set(nodes.map((node) => node.id));

  // An input holds one link: where both sides linked the same one, mine stays.
  const merged = mergeById<GraphEdge>(base.edges, mine.edges, theirs.edges);
  const ownIds = new Set(mine.edges.map((edge) => edge.id));
  const taken = new Map<string, GraphEdge>();
  for (const edge of [...merged].sort((a, b) => Number(ownIds.has(a.id)) - Number(ownIds.has(b.id)))) {
    if (known.has(edge.source) && known.has(edge.target)) taken.set(`${edge.target} ${edge.targetHandle}`, edge);
  }
  const kept = new Set(taken.values());

  const inFolder = new Set<string>();
  const folders = mergeById<Folder>(base.folders ?? [], mine.folders ?? [], theirs.folders ?? []).flatMap((folder) => {
    const left = folder.nodes.filter((id) => known.has(id) && !inFolder.has(id));
    left.forEach((id) => inFolder.add(id));
    return left.length > 0 ? [{ ...folder, nodes: left }] : [];
  });

  return {
    version: 1,
    ...(folders.length > 0 ? { folders } : {}),
    nodes,
    edges: merged.filter((edge) => kept.has(edge)),
  };
}
