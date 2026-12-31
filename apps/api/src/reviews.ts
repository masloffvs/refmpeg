/** Rendered files handed to the person to judge: each is a copy, so a new render or a cleanup leaves it be. */
import { db, projects, reviews, storage, type ProjectRow, type ReviewRow } from '@remppeg/infra';
import { isMediaArtifact, type MediaArtifact } from '@remppeg/node-sdk';
import { registry } from '@remppeg/nodes';
import type { ReviewDTO, ReviewStatus } from '@remppeg/protocol';
import { and, desc, eq, type SQL } from 'drizzle-orm';
import { graphStates } from './planner.ts';
import { Refusal, reviewPrefix } from './store.ts';
import { signArtifact } from './urls.ts';

const extension = (key: string) => key.slice(key.lastIndexOf('.'));

export function toReviewDTO(row: ReviewRow, project: { name: string; superProjectId: string | null }): ReviewDTO {
  const { artifact } = row;
  return {
    id: row.id,
    projectId: row.projectId,
    projectName: project.name,
    superProjectId: project.superProjectId,
    nodeId: row.nodeId,
    title: row.title,
    note: row.note,
    draft: row.draft,
    status: row.status,
    comment: row.comment,
    artifact: signArtifact(artifact),
    downloadUrl: storage.downloadUrl(artifact.s3Key, `${row.title.replace(/[\\/:*?"<>|\r\n]+/g, ' ').trim()}${extension(artifact.s3Key)}`),
    createdAt: row.createdAt.toISOString(),
    decidedAt: row.decidedAt?.toISOString() ?? null,
  };
}

export async function listReviews(filter: { projectId?: string; superProjectId?: string; status?: ReviewStatus } = {}): Promise<ReviewDTO[]> {
  const conditions: SQL[] = [];
  if (filter.projectId) conditions.push(eq(reviews.projectId, filter.projectId));
  if (filter.superProjectId) conditions.push(eq(projects.superProjectId, filter.superProjectId));
  if (filter.status) conditions.push(eq(reviews.status, filter.status));
  const rows = await db
    .select({ review: reviews, name: projects.name, superProjectId: projects.superProjectId })
    .from(reviews)
    .innerJoin(projects, eq(reviews.projectId, projects.id))
    .where(and(...conditions))
    .orderBy(desc(reviews.createdAt));
  return rows.map(({ review, ...project }) => toReviewDTO(review, project));
}

/** Its own copies of the file, its thumbnail and its preview. */
async function keep(artifact: MediaArtifact, base: string): Promise<MediaArtifact> {
  const copy = async (key: string | null, name: string) => {
    if (!key) return null;
    const to = `${base}${name}${extension(key)}`;
    await storage.copy(key, to);
    return to;
  };
  return {
    ...artifact,
    s3Key: (await copy(artifact.s3Key, ''))!,
    thumbKey: await copy(artifact.thumbKey, '.thumb'),
    previewKey: await copy(artifact.previewKey, '.preview'),
  };
}

/**
 * Puts what a node shows now in front of the person. The very same file is not put there twice:
 * a waiting one takes the new words, a judged one is returned with its verdict.
 */
export async function requestReview(
  project: ProjectRow,
  { nodeId, output, title, note }: { nodeId: string; output?: string | undefined; title?: string | undefined; note?: string | undefined },
): Promise<ReviewDTO[]> {
  const node = project.graphJson.nodes.find((one) => one.id === nodeId);
  if (!node) throw new Refusal(`No node ${nodeId}`, 404);
  const state = (await graphStates(project.id, project.graphJson))[nodeId];
  const files = Object.entries(state?.outputs ?? {}).flatMap(([name, artifact]) =>
    (!output || name === output) && isMediaArtifact(artifact) ? [[name, artifact] as const] : [],
  );
  if (files.length === 0) {
    throw new Refusal(`Node ${nodeId} has no rendered video, picture or sound${output ? ` in "${output}"` : ''}. Render it first with run_project or render_draft`, 409);
  }
  const before = await db.select().from(reviews).where(and(eq(reviews.projectId, project.id), eq(reviews.nodeId, nodeId)));
  const named = title ?? `${project.name} · ${registry.of(node)?.meta.title ?? node.type}`;
  const result: ReviewDTO[] = [];
  for (const [name, artifact] of files) {
    const own = files.length > 1 ? `${named} · ${name}` : named;
    let row = before.find((one) => one.output === name && one.artifact.hash === artifact.hash);
    if (row?.status === 'pending' && (title || note !== undefined)) {
      [row] = await db.update(reviews).set({ title: title ? own : row.title, note: note ?? row.note }).where(eq(reviews.id, row.id)).returning();
    } else if (!row) {
      const id = crypto.randomUUID();
      const kept = await keep(artifact, `${reviewPrefix(project.id)}${id}`);
      [row] = await db
        .insert(reviews)
        .values({ id, projectId: project.id, nodeId, output: name, title: own, note: note ?? '', draft: state!.draft ?? false, artifact: kept })
        .returning();
    }
    result.push(toReviewDTO(row!, project));
  }
  return result;
}

async function reviewRow(id: string): Promise<ReviewRow> {
  const [row] = await db.select().from(reviews).where(eq(reviews.id, id));
  if (!row) throw new Refusal('Материал не найден', 404);
  return row;
}

export async function decideReview(id: string, status: ReviewStatus, comment: string): Promise<ReviewDTO> {
  const [row] = await db
    .update(reviews)
    .set({ status, comment, decidedAt: status === 'pending' ? null : new Date() })
    .where(eq(reviews.id, id))
    .returning();
  if (!row) throw new Refusal('Материал не найден', 404);
  const [project] = await db.select().from(projects).where(eq(projects.id, row.projectId));
  return toReviewDTO(row, project!);
}

/** With `onlyPending`, what a person has judged stays. */
export async function deleteReview(id: string, onlyPending = false): Promise<void> {
  const row = await reviewRow(id);
  if (onlyPending && row.status !== 'pending') throw new Refusal('The person has judged it already, so it stays on their page', 409);
  await db.delete(reviews).where(eq(reviews.id, id));
  const { s3Key, thumbKey, previewKey } = row.artifact;
  await Promise.all([s3Key, thumbKey, previewKey].flatMap((key) => (key ? [storage.remove(key)] : [])));
}
