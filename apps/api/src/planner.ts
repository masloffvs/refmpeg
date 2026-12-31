import {
  NodeError, nodeIssues, topologicalOrder, withAncestors, withDescendants,
  type Graph, type GraphIssue, type GraphNode, type MediaArtifact,
} from '@remppeg/node-sdk';
import { callableDefinition, expandProjects, OUTPUT_TYPE, ownerOf, registry, type CalledProject } from '@remppeg/nodes';
import {
  characterIds, createInvocation, db, draftOf, enqueueJob, executeInline, findCached, jobs, loadCharacters, loadModels, mediaAssets, projects, publishJob, runs, saveCached,
  toJobDTO, type Binding, type JobRow, type Outputs,
} from '@remppeg/infra';
import { isTerminal, type NodeStates } from '@remppeg/protocol';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';

interface Resolved {
  node: GraphNode;
  inputHash: string | null;
  /** Set when the result is already available, either inline or from the cache. */
  outputs: Outputs | null;
  issues: GraphIssue[];
  /** The node is configured correctly but cannot work with these particular inputs. */
  error: string | null;
  /** The outputs come from a draft render, or are made from such. */
  draft: boolean;
  /** The key a draft render files the node under, when it differs from `inputHash`. */
  draftHash: string | null;
}

/**
 * `real` is what a render sees. `draft` also takes the stand-ins of earlier draft renders where
 * there is no real result. `view` is `draft` for the editor, which still misses accounts.
 */
type Mode = 'real' | 'draft' | 'view';

async function loadProject(id: string): Promise<CalledProject | null> {
  if (!z.uuid().safeParse(id).success) return null;
  const [row] = await db.select().from(projects).where(eq(projects.id, id));
  return row ? { name: row.name, graph: row.graphJson } : null;
}

/** The graph that is really rendered: every called project unfolded into its nodes. */
async function unfold(graph: Graph) {
  const expansion = await expandProjects(graph, loadProject);
  // So that a call that cannot be made still has ports for the links around it.
  for (const callable of expansion.callables) registry.add(callableDefinition(callable));
  return expansion;
}

/** An error inside a called project is shown on the node that calls it. */
const inside = (nodeId: string, message: string) =>
  ownerOf(nodeId) === nodeId ? message : `Внутри проекта: ${message}`;

/** Works out, without running anything, what is known about every node of a graph. */
async function resolveGraph(
  projectId: string,
  { graph, issues: unmade, projects: called }: Awaited<ReturnType<typeof unfold>>,
  mode: Mode,
  forced: ReadonlySet<string> = new Set(),
): Promise<Map<string, Resolved>> {
  await loadModels(graph.nodes.map((node) => node.type));
  const rows = await db.select().from(mediaAssets).where(inArray(mediaAssets.projectId, [projectId, ...called]));
  const assets = new Map<string, MediaArtifact>();
  for (const row of rows) if (row.metadataJson) assets.set(row.id, row.metadataJson);
  const characters = await loadCharacters(graph.nodes.flatMap((node) => characterIds(registry.of(node), node.params)));

  const memo = new Map<string, Promise<Resolved>>();
  const resolveNode = (node: GraphNode): Promise<Resolved> => {
    const known = memo.get(node.id);
    if (known) return known;
    const result = compute(node);
    memo.set(node.id, result);
    return result;
  };
  const byId = new Map(graph.nodes.map((node) => [node.id, node]));

  async function compute(node: GraphNode): Promise<Resolved> {
    const refused = unmade.filter((issue) => issue.nodeId === node.id);
    const base: Resolved = {
      node,
      inputHash: null,
      outputs: null,
      issues: refused.length > 0 ? refused : nodeIssues(registry, graph, node, { draft: mode === 'draft' }),
      error: null,
      draft: false,
      draftHash: null,
    };
    const incoming = graph.edges.filter((edge) => edge.target === node.id);
    const upstream = await Promise.all(
      incoming.map(async (edge) => {
        const source = byId.get(edge.source);
        const outputs = source ? (await resolveNode(source)).outputs : null;
        const output = outputs?.[edge.sourceHandle.slice('out:'.length)];
        // A model asked for four pictures may return three.
        if (outputs && !output) base.error = 'Предыдущая нода не вернула этот результат';
        return [edge.targetHandle, output] as const;
      }),
    );
    // The editor shows the draft of a node that has no account yet.
    const blocking = mode === 'view' && refused.length === 0 ? nodeIssues(registry, graph, node, { draft: true }) : base.issues;
    if (blocking.length > 0 || base.error) return base;
    const bound = Object.fromEntries(
      upstream.filter((entry): entry is [string, NonNullable<(typeof entry)[1]>] => !!entry[1]),
    );
    if (Object.keys(bound).length !== incoming.length) return base;

    try {
      const definition = registry.of(node)!;
      const invocation = createInvocation(definition, node.params, bound, (id) => assets.get(id), {
        draft: mode !== 'real',
        findCharacter: (id) => characters.get(id),
      });
      const skip = forced.has(ownerOf(node.id));
      let used = invocation;
      let outputs = skip
        ? null
        : definition.runtime === 'inline'
          ? await executeInline(invocation)
          : await findCached(invocation.inputHash);
      const standIn = mode === 'real' ? null : draftOf(invocation);
      if (standIn && !outputs && !skip) {
        outputs = await findCached(standIn.inputHash);
        if (outputs) used = standIn;
      }
      // The node that calls a project shows these results, and they are downloaded by this hash.
      if (outputs && definition.id === OUTPUT_TYPE) await saveCached(used.inputHash, definition.id, outputs);
      const draft = !!outputs && (used !== invocation || (await Promise.all(
        incoming.map(async (edge) => (await resolveNode(byId.get(edge.source)!)).draft),
      )).includes(true));
      return { ...base, inputHash: used.inputHash, outputs, draft, draftHash: standIn?.inputHash ?? null };
    } catch (error) {
      if (error instanceof NodeError) return { ...base, error: error.message };
      throw error;
    }
  }

  // Also rejects cyclic graphs, which would otherwise make resolveNode() wait for itself.
  const order = topologicalOrder(graph);
  const resolved = await Promise.all(order.map(resolveNode));
  return new Map(resolved.map((entry) => [entry.node.id, entry]));
}

async function latestJobs(projectId: string): Promise<Map<string, JobRow>> {
  const rows = await db
    .selectDistinctOn([jobs.nodeId])
    .from(jobs)
    .where(and(eq(jobs.projectId, projectId)))
    .orderBy(jobs.nodeId, desc(jobs.createdAt));
  return new Map(rows.map((row) => [row.nodeId, row]));
}

function toStates(resolved: Map<string, Resolved>, latest: Map<string, JobRow>): NodeStates {
  const states: NodeStates = {};
  for (const [id, entry] of resolved) {
    const row = latest.get(id);
    const base = { inputHash: entry.inputHash, outputs: entry.outputs, error: entry.error, ...(entry.draft ? { draft: true } : {}) };
    if (row && !isTerminal(row.status)) {
      states[id] = { ...base, status: row.status, job: toJobDTO(row) };
    } else if (entry.error) {
      states[id] = { ...base, status: 'error', job: null };
    } else if (entry.outputs) {
      const rendered = row?.status === 'completed' && row.inputHash === entry.inputHash;
      states[id] = { ...base, status: rendered ? 'completed' : 'cached', job: row ? toJobDTO(row) : null };
    } else if (row?.status === 'error' && (row.inputHash === entry.inputHash || (row.draft && row.inputHash === entry.draftHash))) {
      states[id] = { ...base, status: 'error', error: row.errorMessage, job: toJobDTO(row) };
    } else {
      states[id] = { ...base, status: 'idle', job: null };
    }
  }
  return states;
}

/** Puts what happens inside a called project onto the node that calls it. */
function fold(states: NodeStates, resolved: Map<string, Resolved>): NodeStates {
  for (const [id, entry] of resolved) {
    const owner = ownerOf(id);
    if (owner === id) continue;
    const inner = states[id]!;
    delete states[id];
    const state = states[owner];
    if (!state) continue;
    const problem = inner.error ?? entry.issues[0]?.message;
    if (inner.status === 'processing' && inner.job) {
      states[owner] = { ...state, status: 'processing', job: { ...inner.job, nodeId: owner } };
    } else if (problem && !state.outputs) {
      states[owner] = { ...state, status: 'error', error: inside(id, problem) };
    }
  }
  return states;
}

export async function graphStates(projectId: string, graph: Graph): Promise<NodeStates> {
  const [resolved, latest] = await Promise.all([
    unfold(graph).then((expansion) => resolveGraph(projectId, expansion, 'view')),
    latestJobs(projectId),
  ]);
  return fold(toStates(resolved, latest), resolved);
}

export async function startRun(
  projectId: string,
  graph: Graph,
  options: { targets: string[]; force: boolean; draft?: boolean },
): Promise<{ runId: string | null; issues: GraphIssue[]; nodes: NodeStates }> {
  const expansion = await unfold(graph);
  const flat = expansion.graph;
  const known = new Set(flat.nodes.map((node) => node.id));
  const targets = options.targets.filter((id) => known.has(id));
  const wanted = withAncestors(flat, targets.length > 0 ? targets : known);
  const forced = new Set(options.force ? targets : []);
  const draft = options.draft ?? false;
  const resolved = await resolveGraph(projectId, expansion, draft ? 'draft' : 'real', forced);

  const issues: GraphIssue[] = [];
  const broken: string[] = [];
  for (const [id, entry] of resolved) {
    if (!wanted.has(id)) continue;
    if (entry.error) issues.push({ nodeId: ownerOf(id), message: inside(id, entry.error) });
    issues.push(...entry.issues.map((issue) => ({ nodeId: ownerOf(id), message: inside(id, issue.message) })));
    if (entry.error || entry.issues.length > 0) broken.push(id);
  }
  // An unfinished corner of the canvas must not stop the rest from rendering.
  const blocked = withDescendants(flat, broken);

  const created = new Map<string, JobRow>();
  const runId = crypto.randomUUID();
  const rows: (typeof jobs.$inferInsert)[] = [];
  const jobIds = new Map<string, string>();
  for (const node of topologicalOrder(flat)) {
    const entry = resolved.get(node.id)!;
    if (!wanted.has(node.id) || blocked.has(node.id) || entry.outputs) continue;
    const id = crypto.randomUUID();
    jobIds.set(node.id, id);
    const bindings: Record<string, Binding> = {};
    for (const edge of flat.edges.filter((e) => e.target === node.id)) {
      const output = edge.sourceHandle.slice('out:'.length);
      const artifact = resolved.get(edge.source)?.outputs?.[output];
      bindings[edge.targetHandle] = artifact
        ? { artifact }
        : { jobId: jobIds.get(edge.source)!, output };
    }
    const dependsOn = Object.values(bindings).flatMap((b) => ('jobId' in b ? [b.jobId] : []));
    rows.push({
      id,
      projectId,
      runId,
      nodeId: node.id,
      nodeType: node.type,
      paramsJson: node.params,
      bindingsJson: bindings,
      dependsOn: [...new Set(dependsOn)],
      // A draft waits for nobody else: its stand-ins are rendered here, one at a time.
      remote: !draft && registry.of(node)!.runtime === 'remote',
      force: forced.has(ownerOf(node.id)),
      draft,
      inputHash: entry.inputHash,
      status: dependsOn.length > 0 ? 'waiting' : 'queued',
    });
  }

  if (rows.length > 0) {
    const inserted = await db.transaction(async (tx) => {
      await tx.insert(runs).values({ id: runId, projectId });
      return tx.insert(jobs).values(rows).returning();
    });
    for (const row of inserted) created.set(row.nodeId, row);
    await Promise.all(inserted.map(publishJob));
    await Promise.all(
      inserted.filter((row) => row.status === 'queued').map(enqueueJob),
    );
  }

  const latest = await latestJobs(projectId);
  for (const [nodeId, row] of created) latest.set(nodeId, latest.get(nodeId) ?? row);
  return { runId: rows.length > 0 ? runId : null, issues, nodes: fold(toStates(resolved, latest), resolved) };
}
