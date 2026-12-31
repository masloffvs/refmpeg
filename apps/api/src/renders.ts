/** Which projects are rendering now and how far they are. */
import { db, jobs, loadModels, projects, runs } from '@remppeg/infra';
import { ownerOf, registry } from '@remppeg/nodes';
import { isTerminal, type RenderDTO } from '@remppeg/protocol';
import { eq, inArray } from 'drizzle-orm';

export async function activeRenders(): Promise<RenderDTO[]> {
  const rows = await db
    .select({ projectId: jobs.projectId, nodeId: jobs.nodeId, nodeType: jobs.nodeType, status: jobs.status, progress: jobs.progress, draft: jobs.draft })
    .from(jobs)
    .innerJoin(runs, eq(jobs.runId, runs.id))
    .where(eq(runs.status, 'running'));
  if (rows.length === 0) return [];
  await loadModels(rows.map((row) => row.nodeType));
  // A node inside a component is named by the node of the project that calls it.
  const graphs = new Map(
    (await db.select({ id: projects.id, graph: projects.graphJson }).from(projects).where(inArray(projects.id, rows.map((row) => row.projectId))))
      .map((row) => [row.id, row.graph]),
  );
  const byProject = Map.groupBy(rows, (row) => row.projectId);
  return [...byProject].map(([projectId, mine]) => {
    const done = mine.filter((row) => isTerminal(row.status)).length;
    const running = mine.filter((row) => row.status === 'processing').map((row) => {
      const owner = graphs.get(projectId)?.nodes.find((node) => node.id === ownerOf(row.nodeId));
      return registry.get(owner?.type ?? row.nodeType)?.meta.title ?? registry.get(row.nodeType)?.meta.title ?? row.nodeType;
    });
    const progress = mine.reduce((sum, row) => sum + (isTerminal(row.status) ? 100 : row.progress), 0) / mine.length;
    return { projectId, done, total: mine.length, progress: Math.round(progress), draft: mine.every((row) => row.draft), running };
  });
}
