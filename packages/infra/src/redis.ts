import type { ProjectEvent } from '@remppeg/protocol';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { env } from './env.ts';

/** BullMQ blocks on its connections, so commands must wait for Redis instead of failing. */
export const createRedis = () => new Redis(env.REDIS_URL, { maxRetriesPerRequest: null });

export const redis = createRedis();

export const QUEUE = 'remppeg';
export const REMOTE_QUEUE = 'remppeg-remote';
/** Name of the workers that encode on a video card. */
export const GPU_WORKER = 'gpu';
export type QueuePayload = { jobId: string } | { assetId: string } | { uploadId: string } | { photoId: string };
export type QueueJobName = 'node.run' | 'asset.ingest' | 'character.ingest' | 'remotion.prepare';

const options = {
  connection: redis,
  defaultJobOptions: {
    // ffmpeg failures are marked unrecoverable; retries are for S3/Postgres hiccups.
    attempts: 3,
    backoff: { type: 'exponential', delay: 1000 },
    removeOnComplete: true,
    removeOnFail: true,
  },
};
export const queue = new Queue<QueuePayload, void, QueueJobName>(QUEUE, options);
/** Requests to neural networks: they take minutes, but no processor time. */
export const remoteQueue = new Queue<QueuePayload, void, QueueJobName>(REMOTE_QUEUE, options);

const EVENTS = 'remppeg:events:';
export const EVENTS_PATTERN = `${EVENTS}*`;
export const CANCEL_CHANNEL = 'remppeg:cancel';
/** Written by deploy/update.sh while the server is being updated. */
export const UPDATE_KEY = 'remppeg:update';

export const publishEvent = (event: ProjectEvent) =>
  redis.publish(EVENTS + event.projectId, JSON.stringify(event));

export const publishCancel = (jobIds: string[]) =>
  redis.publish(CANCEL_CHANNEL, JSON.stringify(jobIds));
