import { isMediaArtifact } from '@remppeg/node-sdk';
import { isTerminal, type JobDTO, type RunStatus } from '@remppeg/protocol';
import { and, eq, inArray, lt, sql } from 'drizzle-orm';
import { db } from './db.ts';
import { queueRenders } from './dc0.ts';
import { publishCancel, publishEvent, queue, remoteQueue } from './redis.ts';
import { jobs, nodeCache, runs, type JobRow, type Outputs } from './schema.ts';
import { storage } from './storage.ts';

const ACTIVE = ['waiting', 'queued', 'processing'] as const;

export const toJobDTO = (row: JobRow): JobDTO => ({
  id: row.id,
  runId: row.runId,
  nodeId: row.nodeId,
  draft: row.draft,
  status: row.status,
  progress: row.progress,
  inputHash: row.inputHash,
  outputs: row.outputsJson,
  error: row.errorMessage,
  worker: row.worker,
  createdAt: row.createdAt.toISOString(),
  durationMs:
    row.startedAt && row.finishedAt ? row.finishedAt.getTime() - row.startedAt.getTime() : null,
});

export const publishJob = (row: JobRow) =>
  publishEvent({ type: 'job', projectId: row.projectId, job: toJobDTO(row) });

const queueOf = (job: Pick<JobRow, 'remote'>) => (job.remote ? remoteQueue : queue);

/** Adding is idempotent: BullMQ ignores an id it already holds. */
export const enqueueJob = (job: Pick<JobRow, 'id' | 'remote'>) =>
  queueOf(job).add('node.run', { jobId: job.id }, { jobId: job.id });

/* ── Cache ───────────────────────────────────────────────────────────────── */

export async function findCached(inputHash: string): Promise<Outputs | null> {
  const [row] = await db.select().from(nodeCache).where(eq(nodeCache.inputHash, inputHash));
  if (!row) return null;
  const { outputs } = row.metadataJson;
  const present = await Promise.all(
    Object.values(outputs).filter(isMediaArtifact).map((artifact) => storage.exists(artifact.s3Key)),
  );
  if (present.every(Boolean)) return outputs;
  // The object expired or was removed: forget the entry so that the node renders again.
  await db.delete(nodeCache).where(eq(nodeCache.inputHash, inputHash));
  return null;
}

const primaryKey = (outputs: Outputs) =>
  Object.values(outputs).find(isMediaArtifact)?.s3Key ?? null;

export async function saveCached(inputHash: string, nodeType: string, outputs: Outputs) {
  const values = { s3Key: primaryKey(outputs), metadataJson: { outputs } };
  await db
    .insert(nodeCache)
    .values({ inputHash, nodeType, ...values })
    .onConflictDoUpdate({ target: nodeCache.inputHash, set: values });
}

/* ── Run lifecycle ───────────────────────────────────────────────────────── */

type Settlement =
  | { status: 'completed' | 'cached'; inputHash: string; outputs: Outputs }
  | { status: 'error'; error: string };

/**
 * Finishes a job and moves its run forward. Safe to repeat: everything is derived from the
 * rows, so a worker that dies halfway is healed by the BullMQ retry or by `reconcile()`.
 */
export async function settleJob(job: Pick<JobRow, 'id' | 'runId'>, result: Settlement) {
  const [row] = await db
    .update(jobs)
    .set({
      status: result.status,
      finishedAt: new Date(),
      ...(result.status === 'error'
        ? { errorMessage: result.error }
        : {
            progress: 100,
            inputHash: result.inputHash,
            outputsJson: result.outputs,
            outputS3Key: primaryKey(result.outputs),
          }),
    })
    // A job cancelled in the meantime stays cancelled.
    .where(and(eq(jobs.id, job.id), inArray(jobs.status, [...ACTIVE])))
    .returning();
  if (row) await publishJob(row);
  await advanceRun(job.runId);
}

/** Queues jobs whose dependencies are done, drops those that can never run, closes the run. */
export async function advanceRun(runId: string): Promise<void> {
  const rows = await db.select().from(jobs).where(eq(jobs.runId, runId));
  const status = new Map(rows.map((row) => [row.id, row.status]));

  const ready: JobRow[] = [];
  const doomed: string[] = [];
  // A dropped job dooms its own dependents, so repeat until nothing changes.
  for (let changed = true; changed; ) {
    changed = false;
    for (const row of rows) {
      if (status.get(row.id) !== 'waiting') continue;
      const dependencies = row.dependsOn.map((id) => status.get(id));
      if (dependencies.some((s) => s === 'error' || s === 'canceled')) {
        status.set(row.id, 'canceled');
        doomed.push(row.id);
        changed = true;
      }
    }
  }
  for (const row of rows) {
    if (status.get(row.id) !== 'waiting') continue;
    const done = row.dependsOn.every((id) => {
      const s = status.get(id);
      return s === 'completed' || s === 'cached';
    });
    if (done) ready.push(row);
  }

  if (doomed.length > 0) {
    const dropped = await db
      .update(jobs)
      .set({ status: 'canceled', errorMessage: 'Не выполнена предыдущая нода', finishedAt: new Date() })
      .where(and(inArray(jobs.id, doomed), eq(jobs.status, 'waiting')))
      .returning();
    await Promise.all(dropped.map(publishJob));
  }
  if (ready.length > 0) {
    // Queue first, then mark: a crash in between repeats the add instead of losing the job.
    await Promise.all(ready.map(enqueueJob));
    const queued = await db
      .update(jobs)
      .set({ status: 'queued' })
      .where(and(inArray(jobs.id, ready.map((row) => row.id)), eq(jobs.status, 'waiting')))
      .returning();
    await Promise.all(queued.map(publishJob));
  }

  if (![...status.values()].every(isTerminal)) return;
  const finals = [...status.values()];
  const outcome: RunStatus = finals.includes('error')
    ? 'error'
    : finals.includes('canceled')
      ? 'canceled'
      : 'completed';
  const [closed] = await db
    .update(runs)
    .set({ status: outcome, finishedAt: new Date() })
    .where(and(eq(runs.id, runId), eq(runs.status, 'running')))
    .returning();
  if (closed) {
    // Sending is optional and happens later: it must never fail a render.
    await queueRenders(runId).catch((error) => console.error('dc0: the results of the run are not queued', error));
    await publishEvent({ type: 'run', projectId: closed.projectId, runId, status: outcome });
  }
}

export async function cancelRuns(where: { projectId: string }): Promise<number> {
  const active = await db
    .update(jobs)
    .set({ status: 'canceled', finishedAt: new Date() })
    .where(and(eq(jobs.projectId, where.projectId), inArray(jobs.status, [...ACTIVE])))
    .returning();
  const ids = active.map((row) => row.id);
  if (ids.length > 0) await publishCancel(ids);
  // Running jobs are locked and refuse removal; their worker aborts them instead.
  await Promise.all(active.map((row) => queueOf(row).remove(row.id).catch(() => 0)));
  await Promise.all(active.map(publishJob));
  const open = await db
    .select({ id: runs.id })
    .from(runs)
    .where(and(eq(runs.projectId, where.projectId), eq(runs.status, 'running')));
  await Promise.all(open.map((run) => advanceRun(run.id)));
  return ids.length;
}

/** Repairs runs left behind by a crash or a wiped Redis. Called periodically by the API. */
export async function reconcile(): Promise<void> {
  const open = await db
    .select({ id: runs.id })
    .from(runs)
    .where(and(eq(runs.status, 'running'), lt(runs.createdAt, sql`now() - interval '30 seconds'`)));
  for (const { id } of open) {
    await advanceRun(id);
    const pending = await db
      .select({ id: jobs.id, remote: jobs.remote })
      .from(jobs)
      .where(and(eq(jobs.runId, id), inArray(jobs.status, ['queued', 'processing'])));
    for (const job of pending) {
      if (!(await queueOf(job).getJob(job.id))) await enqueueJob(job);
    }
  }
}
