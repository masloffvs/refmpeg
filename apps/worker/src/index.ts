import {
  CANCEL_CHANNEL, createRedis, db, GPU_WORKER, jobs, QUEUE, REMOTE_QUEUE, setProjectUpload, settleJob, type QueueJobName,
  type QueuePayload,
} from '@remppeg/infra';
import { DelayedError, Worker, type Job } from 'bullmq';
import { eq } from 'drizzle-orm';
import { detectGpu } from './gpu.ts';
import { failAsset, failPhoto, ingestAsset, ingestPhoto } from './ingest.ts';
import { prepareProject } from './remotion.ts';
import { BusyError, runNode, WORKER_NAME } from './run-node.ts';

const encoders = await detectGpu();
const controllers = new Map<string, AbortController>();

/** Both queues are served the same way; only the number of jobs at a time differs. */
const serve = (name: string, concurrency: number) => new Worker<QueuePayload, void, QueueJobName>(
  name,
  async (job, token) => {
    const id = 'jobId' in job.data ? job.data.jobId
      : 'assetId' in job.data ? job.data.assetId
      : 'photoId' in job.data ? job.data.photoId : job.data.uploadId;
    const controller = new AbortController();
    // Registered before the first query, so a cancel that arrives in between is not missed.
    controllers.set(id, controller);
    try {
      if ('jobId' in job.data) await runNode(id, controller.signal);
      else if ('assetId' in job.data) await ingestAsset(id, controller.signal);
      else if ('photoId' in job.data) await ingestPhoto(id, controller.signal);
      else await prepareProject(id, controller.signal);
    } catch (error) {
      if (!(error instanceof BusyError)) throw error;
      await job.moveToDelayed(Date.now() + 1000, token);
      throw new DelayedError();
    } finally {
      controllers.delete(id);
    }
  },
  {
    connection: createRedis(),
    // Shown in the editor, which counts the workers by asking Redis for connected clients.
    ...(encoders.length > 0 ? { name: GPU_WORKER } : {}),
    concurrency,
    // A dead replica stops renewing its lock, and another one picks the job up in ~15–25 s.
    lockDuration: 15_000,
    stalledInterval: 10_000,
    maxStalledCount: 3,
  },
);
const workers = [
  serve(QUEUE, Number(process.env.WORKER_CONCURRENCY ?? 1)),
  // Neural networks run elsewhere: waiting for them must not hold up a render.
  serve(REMOTE_QUEUE, Number(process.env.REMOTE_CONCURRENCY ?? 4)),
];

/** Reached only when every retry is spent, or a job kept killing the replicas that ran it. */
async function onFailed(job: Job<QueuePayload, void, QueueJobName> | undefined, error: Error) {
  console.error(`job ${job?.id} failed (attempt ${job?.attemptsMade})`, error);
  if (!job || (job.attemptsMade < (job.opts.attempts ?? 1) && !job.finishedOn)) return;
  const message = `Сбой воркера: ${error.message}`;
  try {
    if ('assetId' in job.data) return void (await failAsset(job.data.assetId, message));
    if ('photoId' in job.data) return void (await failPhoto(job.data.photoId, message));
    if ('uploadId' in job.data) return void (await setProjectUpload(job.data.uploadId, { state: 'error', error: message }));
    const [row] = await db.select().from(jobs).where(eq(jobs.id, job.data.jobId));
    if (row) await settleJob(row, { status: 'error', error: message });
  } catch (cause) {
    console.error('could not record the failure', cause);
  }
}
for (const worker of workers) {
  worker.on('failed', onFailed);
  worker.on('error', (error) => console.error('worker error', error.message));
}

const subscriber = createRedis();
subscriber.on('message', (_channel: string, payload: string) => {
  for (const id of JSON.parse(payload) as string[]) controllers.get(id)?.abort();
});
await subscriber.subscribe(CANCEL_CHANNEL);

/** `docker compose stop` and scale-downs let the current job finish first. */
async function shutdown() {
  await Promise.all(workers.map((worker) => worker.close()));
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

console.log(`Worker ${WORKER_NAME} is ready, encoding on ${encoders.join(', ') || 'the CPU'}`);
