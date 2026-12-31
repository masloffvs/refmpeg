import { mkdir, rm } from 'node:fs/promises';
import { hostname } from 'node:os';
import { extname, join } from 'node:path';
import { filesOf, NodeError, type Artifact, type MediaArtifact } from '@remppeg/node-sdk';
import { FFmpegCommand } from '@remppeg/node-sdk/ffmpeg';
import { OUTPUT_TYPE, registry } from '@remppeg/nodes';
import {
  advanceRun, characterIds, createInvocation, db, draftOf, execute, executeInline, findCached, jobs, loadCharacters, loadModels, mediaAssets,
  openLibraryClip, openLibrarySound, publishJob, saveCached, settleJob, storage, type JobRow,
} from '@remppeg/infra';
import { and, eq, inArray } from 'drizzle-orm';
import { describeFile } from './artifacts.ts';
import { probe, runFFmpeg } from './ffmpeg-runner.ts';
import { acquireLock } from './lock.ts';
import { runMl } from './ml.ts';
import { remoteCalls } from './remote.ts';
import { renderProject } from './remotion.ts';
import { speak } from './speak.ts';

export const WORKER_NAME = hostname();
const PUBLISH_EVERY = 150;
const PERSIST_EVERY = 2_000;

/** Thrown when another replica is rendering the same hash right now. */
export class BusyError extends Error {}

async function loadInvocation(job: JobRow) {
  await loadModels([job.nodeType]);
  const definition = registry.of({ type: job.nodeType, params: job.paramsJson });
  if (!definition) throw new NodeError(`Неизвестный тип ноды «${job.nodeType}»`);

  const upstreamIds = Object.values(job.bindingsJson).flatMap((b) => ('jobId' in b ? [b.jobId] : []));
  const upstream = upstreamIds.length
    ? await db.select().from(jobs).where(inArray(jobs.id, upstreamIds))
    : [];
  const bound: Record<string, Artifact> = {};
  for (const [handle, binding] of Object.entries(job.bindingsJson)) {
    const artifact =
      'artifact' in binding
        ? binding.artifact
        : upstream.find((row) => row.id === binding.jobId)?.outputsJson?.[binding.output];
    if (!artifact) throw new NodeError('Результат предыдущей ноды недоступен');
    bound[handle] = artifact;
  }

  // By id: a node of a called project works with the files of that project.
  const wanted = Object.entries(definition.params).flatMap(([name, param]) =>
    param.control.type === 'asset' && typeof job.paramsJson[name] === 'string' ? [job.paramsJson[name]] : [],
  );
  const assets = new Map<string, MediaArtifact>();
  if (wanted.length > 0) {
    const rows = await db.select().from(mediaAssets).where(inArray(mediaAssets.id, wanted));
    for (const row of rows) if (row.metadataJson) assets.set(row.id, row.metadataJson);
  }
  const characters = await loadCharacters(characterIds(definition, job.paramsJson));
  return createInvocation(definition, job.paramsJson, bound, (id) => assets.get(id), {
    draft: job.draft,
    findCharacter: (id) => characters.get(id),
  });
}

/** Runs one job. Throws only when BullMQ should retry; user-facing failures are settled here. */
export async function runNode(jobId: string, signal: AbortSignal): Promise<void> {
  const [job] = await db
    .update(jobs)
    .set({ status: 'processing', startedAt: new Date(), worker: WORKER_NAME, progress: 0 })
    .where(and(eq(jobs.id, jobId), inArray(jobs.status, ['waiting', 'queued', 'processing'])))
    .returning();
  if (!job) {
    // Cancelled, or finished by an attempt that died before moving the run on.
    const [known] = await db.select().from(jobs).where(eq(jobs.id, jobId));
    if (known) await advanceRun(known.runId);
    return;
  }

  const dir = `/tmp/job-${job.id}`;
  let lock: Awaited<ReturnType<typeof acquireLock>> = null;
  try {
    let invocation = await loadInvocation(job);
    const standIn = job.draft ? draftOf(invocation) : null;
    if (standIn) {
      // A real result that is already there costs nothing and beats any stand-in.
      const real = job.force ? null : await findCached(invocation.inputHash);
      if (real) return await settleJob(job, { status: 'cached', inputHash: invocation.inputHash, outputs: real });
      invocation = standIn;
    }
    const { definition, inputHash } = invocation;
    const finish = (status: 'completed' | 'cached', outputs: Awaited<ReturnType<typeof execute>>) =>
      settleJob(job, { status, inputHash, outputs });

    if (definition.runtime === 'inline') {
      const outputs = await executeInline(invocation);
      // Downloaded from the node that called the project.
      if (definition.id === OUTPUT_TYPE) await saveCached(inputHash, definition.id, outputs);
      return await finish('completed', outputs);
    }
    const hit = job.force ? null : await findCached(inputHash);
    if (hit) return await finish('cached', hit);

    lock = await acquireLock(inputHash, job.id);
    if (!lock) throw new BusyError();

    await db.update(jobs).set({ inputHash }).where(eq(jobs.id, job.id));
    const report = progressReporter({ ...job, inputHash });
    report(0);

    await mkdir(dir, { recursive: true });
    const media = [
      ...Object.values(invocation.inputs), ...Object.values(invocation.assets), ...Object.values(invocation.characters),
    ].flatMap(filesOf);
    const paths = new Map<string, string>();
    media.forEach((artifact, i) => {
      if (!paths.has(artifact.s3Key)) {
        paths.set(artifact.s3Key, join(dir, `input-${i}${extname(artifact.s3Key)}`));
      }
    });
    await Promise.all([...paths].map(([key, path]) => storage.download(key, path)));
    signal.throwIfAborted();

    const durations = new Map(media.map((a) => [paths.get(a.s3Key)!, a.info.duration]));
    let files = 0;
    const tempFile = (extension: string) => join(dir, `temp-${files++}${extension}`);
    const remote = remoteCalls({ job, inputHash, signal, tempFile, report });
    const outputs = await execute(invocation, {
      pathOf: (artifact) => paths.get(artifact.s3Key)!,
      store: (path, kind) => describeFile({ path, kind, dir, signal }),
      ctx: {
        signal,
        tempFile,
        reportProgress: report,
        // Whatever a node makes of the flag, a draft render never reaches a provider.
        callModel: job.draft
          ? async () => { throw new NodeError('В черновом рендере платные запросы запрещены'); }
          : remote.callModel,
        speak: (text) => speak(text, { signal, tempFile }),
        download: remote.download,
        renderProject: (render) => renderProject(render, { signal, tempFile, report }),
        ml: (task) => runMl(task, { signal, tempFile, report }),
        readText: (path) => Bun.file(path).text(),
        librarySound: async (id) => {
          const path = tempFile('.mp3');
          await openLibrarySound(id, path);
          return path;
        },
        libraryClip: async (id) => {
          const path = tempFile('.mp4');
          await openLibraryClip(id, path);
          return path;
        },
        ffprobe: (path) => probe(path, { signal }),
        writeText: async (extension, content) => {
          const path = tempFile(extension);
          await Bun.write(path, content);
          return path;
        },
        ffmpeg: () =>
          new FFmpegCommand((command) =>
            runFFmpeg(command, {
              signal,
              durationOf: (path) => durations.get(path) ?? null,
              onProgress: report,
            }),
          ),
      },
    });
    signal.throwIfAborted();
    await saveCached(inputHash, definition.id, outputs);
    // A paid request that a draft stood in for may still be on its way to a real render.
    if (definition.runtime === 'remote' && !job.draft) await remote.forget();
    await finish('completed', outputs);
  } catch (error) {
    if (signal.aborted) return;
    if (error instanceof BusyError) {
      await db
        .update(jobs)
        .set({ status: 'queued', startedAt: null, worker: null })
        .where(and(eq(jobs.id, job.id), eq(jobs.status, 'processing')));
    }
    if (!(error instanceof NodeError)) throw error;
    await settleJob(job, { status: 'error', error: error.message });
  } finally {
    await lock?.release();
    await rm(dir, { recursive: true, force: true });
  }
}

/** Live updates go through Redis; Postgres only gets enough to survive a page reload. */
function progressReporter(job: JobRow) {
  let published = -Infinity;
  let persisted = Date.now();
  return (percent: number) => {
    const progress = Math.min(100, Math.max(0, percent));
    const now = Date.now();
    if (now - published < PUBLISH_EVERY && progress < 100) return;
    published = now;
    void publishJob({ ...job, progress }).catch(() => {});
    if (now - persisted < PERSIST_EVERY) return;
    persisted = now;
    void db
      .update(jobs)
      .set({ progress })
      .where(and(eq(jobs.id, job.id), eq(jobs.status, 'processing')))
      .catch(() => {});
  };
}
