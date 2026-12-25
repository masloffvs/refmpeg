import type { ProjectEvent } from '@remppeg/protocol';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { env } from './env.ts';

/** BullMQ blocks on its connections, so commands must wait for Redis instead of failing. */
export const createRedis = () => new Redis(env.REDIS_URL, { maxRetriesPerRequest: null });

export const redis = createRedis();

export const QUEUE = 'remppeg';
/** Name of the workers that encode on a video card. */
export const GPU_WORKER = 'gpu';
export type QueuePayload = { jobId: string } | { assetId: string };
export type QueueJobName = 'node.run' | 'asset.ingest';

export const queue = new Queue<QueuePayload, void, QueueJobName>(QUEUE, {
  connection: redis,
  defaultJobOptions: {
    // ffmpeg failures are marked unrecoverable; retries are for S3/Postgres hiccups.
    attempts: 3,
    backoff: { type: 'exponential', delay: 1000 },
    removeOnComplete: true,
    removeOnFail: true,
  },
});

const EVENTS = 'remppeg:events:';
export const EVENTS_PATTERN = `${EVENTS}*`;
export const CANCEL_CHANNEL = 'remppeg:cancel';

export const publishEvent = (event: ProjectEvent) =>
  redis.publish(EVENTS + event.projectId, JSON.stringify(event));

export const publishCancel = (jobIds: string[]) =>
  redis.publish(CANCEL_CHANNEL, JSON.stringify(jobIds));
