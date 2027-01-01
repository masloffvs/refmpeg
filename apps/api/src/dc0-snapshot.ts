/**
 * The state of a project as DC0 keeps it: everything it takes to bring the project back, except the
 * bytes of its files, which are sent once each and named here by their content. API keys are not part
 * of it. Nothing here touches the database.
 */
import { characterViewSchema, graphSchema, type Graph } from '@remppeg/node-sdk';
import { canonicalJson, sha256 } from '@remppeg/node-sdk/hash';
import { z } from 'zod';

const sha = z.string().regex(/^[0-9a-f]{64}$/);
const extension = z.string().regex(/^[a-z0-9]{1,8}$/);

export const snapshotSchema = z.object({
  version: z.literal(1),
  project: z.object({
    id: z.uuid(),
    name: z.string().min(1).max(200),
    role: z.enum(['entry', 'final']).nullable(),
    graph: graphSchema,
    viewport: z.object({ x: z.number(), y: z.number(), zoom: z.number() }).nullable(),
  }),
  superProject: z.object({ id: z.uuid(), name: z.string().min(1).max(200) }).nullable(),
  assets: z.array(z.object({ id: z.uuid(), name: z.string().max(500), key: sha, ext: extension })),
  characters: z.array(z.object({
    id: z.uuid(),
    name: z.string(),
    description: z.string(),
    photos: z.array(z.object({ id: z.uuid(), view: characterViewSchema, name: z.string().max(500), key: sha, ext: extension })),
  })),
  /** Nodes that are not built in, as the `models` table holds them. */
  models: z.array(z.looseObject({ type: z.string() })),
  /** Archives of Remotion projects among them. */
  archives: z.array(sha),
});
export type Snapshot = z.infer<typeof snapshotSchema>;

export const extensionOf = (key: string) => /\.([a-z0-9]{1,8})$/i.exec(key)?.[1]?.toLowerCase() ?? 'bin';

/** Where the canvas was looked at is not a change worth another version. */
export const snapshotHash = (snapshot: Snapshot) =>
  sha256(canonicalJson({ ...snapshot, project: { ...snapshot.project, viewport: null } }));

/** Every text among the params of the graph: the ids of files and characters are looked for in them. */
export function paramStrings(graph: Graph): Set<string> {
  const found = new Set<string>();
  const walk = (value: unknown): void => {
    if (typeof value === 'string') found.add(value);
    else if (value && typeof value === 'object') Object.values(value).forEach(walk);
  };
  graph.nodes.forEach((node) => walk(node.params));
  return found;
}

/** A copy of the graph in which the params name the new ids instead of the old ones. */
export function renameIds(graph: Graph, ids: ReadonlyMap<string, string>): Graph {
  const walk = (value: unknown): unknown => {
    if (typeof value === 'string') return ids.get(value) ?? value;
    if (Array.isArray(value)) return value.map(walk);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, walk(item)]));
    return value;
  };
  return { ...graph, nodes: graph.nodes.map((node) => ({ ...node, params: walk(node.params) as Record<string, unknown> })) };
}

const QUIET = 30_000;
const APART = 2 * 60_000;

/**
 * Whether a changed project is saved now or a little later: while somebody is editing it, every
 * autosave would become a version of its own.
 */
export const settled = (updatedAt: Date, savedAt: Date | null, now: number) =>
  now - updatedAt.getTime() >= QUIET && (savedAt === null || now - savedAt.getTime() >= APART);
