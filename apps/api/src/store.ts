/** Changes to projects that the editor's REST routes and the MCP tools both make. */
import { cancelRuns, db, mediaAssets, projects, publishAsset, publishEvent, queue, storage, type AssetRow, type ProjectRow } from '@remppeg/infra';
import { emptyGraph, graphRevision, type Graph } from '@remppeg/node-sdk';
import { MAX_UPLOAD_BYTES, type Viewport } from '@remppeg/protocol';
import { and, eq } from 'drizzle-orm';

/** An expected "no" whose message is written for whoever asked. */
export class Refusal extends Error {
  constructor(
    message: string,
    readonly status: 404 | 409 | 413,
  ) {
    super(message);
  }
}

export const assetPrefix = (projectId: string, assetId = '') => `projects/${projectId}/assets/${assetId}`;

export async function createProject(name: string, graph: Graph = emptyGraph(), id?: string): Promise<ProjectRow> {
  const [row] = await db.insert(projects).values({ ...(id ? { id } : {}), name, graphJson: graph }).returning();
  return row!;
}

export async function deleteProject(id: string): Promise<void> {
  await cancelRuns({ projectId: id });
  await db.delete(projects).where(eq(projects.id, id));
  await storage.removePrefix(assetPrefix(id));
}

/**
 * Stores a graph. With `base`, only over the graph that has that revision: the row is locked for
 * the comparison, so of two writers that started from the same graph one is told to look again.
 */
export async function writeGraph(
  projectId: string,
  graph: Graph,
  { base, viewport }: { base?: string | undefined; viewport?: Viewport | null },
): Promise<void> {
  await db.transaction(async (tx) => {
    const [row] = await tx.select({ graph: projects.graphJson }).from(projects).where(eq(projects.id, projectId)).for('update');
    if (!row) throw new Refusal('Проект не найден', 404);
    if (base !== undefined && graphRevision(row.graph) !== base) {
      throw new Refusal('Проект изменили, пока вы его правили', 409);
    }
    await tx
      .update(projects)
      .set({ graphJson: graph, ...(viewport === undefined ? {} : { viewport }), updatedAt: new Date() })
      .where(eq(projects.id, projectId));
  });
}

/** Tells every editor that has the project open to fetch the graph again. */
export const announceGraph = (projectId: string) => publishEvent({ type: 'graph', projectId });

/** Step 1 of an upload: a row and a URL, so that the bytes go straight to the storage. */
export async function reserveUpload(projectId: string, name: string, size: number) {
  const id = crypto.randomUUID();
  const extension = /\.([a-z0-9]{1,8})$/i.exec(name)?.[1]?.toLowerCase() ?? 'bin';
  const s3Key = `${assetPrefix(projectId, id)}/source.${extension}`;
  const [row] = await db.insert(mediaAssets).values({ id, projectId, name, size, s3Key }).returning();
  return { row: row!, uploadUrl: storage.uploadUrl(s3Key) };
}

/** Step 2: the upload is done, let a worker probe it. */
export async function completeUpload(id: string): Promise<AssetRow> {
  const [asset] = await db.select().from(mediaAssets).where(eq(mediaAssets.id, id));
  if (!asset) throw new Refusal('Файл не найден', 404);
  if (!(await storage.exists(asset.s3Key))) throw new Refusal('Файл ещё не загружен в хранилище', 409);
  // A presigned PUT cannot limit the size, so the real one is checked here.
  const size = await storage.size(asset.s3Key);
  if (size > MAX_UPLOAD_BYTES) {
    await storage.removePrefix(`${assetPrefix(asset.projectId, id)}/`);
    await db.delete(mediaAssets).where(eq(mediaAssets.id, id));
    throw new Refusal('Файл больше 5 ГБ', 413);
  }
  const [row] = await db
    .update(mediaAssets)
    .set({ status: 'processing', size })
    .where(and(eq(mediaAssets.id, id), eq(mediaAssets.status, 'uploading')))
    .returning();
  if (row) {
    await queue.add('asset.ingest', { assetId: id }, { jobId: `asset-${id}` });
    await publishAsset(row);
  }
  return row ?? asset;
}
