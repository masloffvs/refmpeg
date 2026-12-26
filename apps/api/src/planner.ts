import {
  NodeError, nodeIssues, topologicalOrder, withAncestors, withDescendants,
  type Graph, type GraphIssue, type GraphNode, type MediaArtifact,
} from '@remppeg/node-sdk';
import { registry } from '@remppeg/nodes';
import {
  createInvocation, db, enqueueJob, executeInline, findCached, jobs, loadModels, mediaAssets, publishJob, runs,
  toJobDTO, type Binding, type JobRow, type Outputs,
} from '@remppeg/infra';
import { isTerminal, type NodeStates } from '@remppeg/protocol';
import { and, desc, eq } from 'drizzle-orm';

interface Resolved {
  node: GraphNode;
  inputHash: string | null;
  /** Set when the result is already available, either inline or from the cache. */
  outputs: Outputs | null;
  issues: GraphIssue[];
  /** The node is configured correctly but cannot work with these particular inputs. */
  error: string | null;
}

/** Works out, without running anything, what is known about every node of a graph. */
async function resolveGraph(
  projectId: string,
  graph: Graph,
  forced: ReadonlySet<string> = new Set(),
): Promise<Map<string, Resolved>> {
  await loadModels(graph.nodes.map((node) => node.type));
  const rows = await db.select().from(mediaAssets).where(eq(mediaAssets.projectId, projectId));
  const assets = new Map<string, MediaArtifact>();
  for (const row of rows) if (row.metadataJson) assets.set(row.id, row.metadataJson);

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
    const base: Resolved = {
      node,
      inputHash: null,
      outputs: null,
      issues: nodeIssues(registry, graph, node),
      error: null,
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
    if (base.issues.length > 0 || base.error) return base;
    const bound = Object.fromEntries(
      upstream.filter((entry): entry is [string, NonNullable<(typeof entry)[1]>] => !!entry[1]),
    );
    if (Object.keys(bound).length !== incoming.length) return base;

    try {
      const definition = registry.get(node.type)!;
      const invocation = createInvocation(definition, node.params, bound, (id) => assets.get(id));
      const outputs = forced.has(node.id)
        ? null
        : definition.runtime === 'inline'
          ? await executeInline(invocation)
          : await findCached(invocation.inputHash);
      return { ...base, inputHash: invocation.inputHash, outputs };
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
    const base = { inputHash: entry.inputHash, outputs: entry.outputs, error: entry.error };
    if (row && !isTerminal(row.status)) {
      states[id] = { ...base, status: row.status, job: toJobDTO(row) };
    } else if (entry.error) {
      states[id] = { ...base, status: 'error', job: null };
    } else if (entry.outputs) {
      const rendered = row?.status === 'completed' && row.inputHash === entry.inputHash;
      states[id] = { ...base, status: rendered ? 'completed' : 'cached', job: row ? toJobDTO(row) : null };
    } else if (row?.status === 'error' && row.inputHash === entry.inputHash) {
      states[id] = { ...base, status: 'error', error: row.errorMessage, job: toJobDTO(row) };
    } else {
      states[id] = { ...base, status: 'idle', job: null };
    }
  }
  return states;
}

export async function graphStates(projectId: string, graph: Graph): Promise<NodeStates> {
  const [resolved, latest] = await Promise.all([
    resolveGraph(projectId, graph),
    latestJobs(projectId),
  ]);
  return toStates(resolved, latest);
}

export async function startRun(
  projectId: string,
  graph: Graph,
  options: { targets: string[]; force: boolean },
): Promise<{ runId: string | null; issues: GraphIssue[]; nodes: NodeStates }> {
  const known = new Set(graph.nodes.map((node) => node.id));
  const targets = options.targets.filter((id) => known.has(id));
  const wanted = withAncestors(graph, targets.length > 0 ? targets : known);
  const forced = new Set(options.force ? targets : []);
  const resolved = await resolveGraph(projectId, graph, forced);

  const issues: GraphIssue[] = [];
  const broken: string[] = [];
  for (const [id, entry] of resolved) {
    if (!wanted.has(id)) continue;
    if (entry.error) issues.push({ nodeId: id, message: entry.error });
    issues.push(...entry.issues);
    if (entry.error || entry.issues.length > 0) broken.push(id);
  }
  // An unfinished corner of the canvas must not stop the rest from rendering.
  const blocked = withDescendants(graph, broken);

  const created = new Map<string, JobRow>();
  const runId = crypto.randomUUID();
  const rows: (typeof jobs.$inferInsert)[] = [];
  const jobIds = new Map<string, string>();
  for (const node of topologicalOrder(graph)) {
    const entry = resolved.get(node.id)!;
    if (!wanted.has(node.id) || blocked.has(node.id) || entry.outputs) continue;
    const id = crypto.randomUUID();
    jobIds.set(node.id, id);
    const bindings: Record<string, Binding> = {};
    for (const edge of graph.edges.filter((e) => e.target === node.id)) {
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
      remote: registry.get(node.type)!.runtime === 'remote',
      force: forced.has(node.id),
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
  return { runId: rows.length > 0 ? runId : null, issues, nodes: toStates(resolved, latest) };
}
