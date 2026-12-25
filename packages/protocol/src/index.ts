import { graphSchema, type Artifact, type GraphIssue, type MediaKind } from '@remppeg/node-sdk';
import { z } from 'zod';

/* ── Status ──────────────────────────────────────────────────────────────── */

export const JOB_STATUSES = [
  'waiting', // depends on unfinished jobs of the same run
  'queued', // sitting in BullMQ
  'processing',
  'completed',
  'cached',
  'error',
  'canceled',
] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

const RANK: Record<JobStatus, number> = {
  waiting: 0, queued: 1, processing: 2, completed: 3, cached: 3, error: 3, canceled: 3,
};
export const isTerminal = (status: JobStatus) => RANK[status] === 3;
/** Events and snapshots race each other; a job never moves backwards. */
export const isRegression = (from: JobStatus, to: JobStatus) => RANK[to] < RANK[from];

export type RunStatus = 'running' | 'completed' | 'error' | 'canceled';

/* ── DTOs ────────────────────────────────────────────────────────────────── */

export type ArtifactDTO = Artifact & {
  /** Presigned, Range-capable. Absent for numbers and strings. */
  url?: string;
  previewUrl?: string;
  thumbUrl?: string;
};
export type OutputsDTO = Record<string, ArtifactDTO>;

export interface JobDTO {
  id: string;
  runId: string;
  nodeId: string;
  status: JobStatus;
  progress: number;
  inputHash: string | null;
  outputs: OutputsDTO | null;
  error: string | null;
  /** Hostname of the replica that handled the job. */
  worker: string | null;
  durationMs: number | null;
  createdAt: string;
}

/** What the canvas shows for one node of the *current* graph. */
export interface NodeStateDTO {
  status: 'idle' | JobStatus;
  inputHash: string | null;
  outputs: OutputsDTO | null;
  error: string | null;
  job: JobDTO | null;
}

export type AssetStatus = 'uploading' | 'processing' | 'ready' | 'error';
export interface AssetDTO {
  id: string;
  projectId: string;
  name: string;
  status: AssetStatus;
  kind: MediaKind | null;
  artifact: ArtifactDTO | null;
  error: string | null;
  size: number;
  createdAt: string;
}

export interface ProjectSummaryDTO {
  id: string;
  name: string;
  nodeCount: number;
  thumbUrl: string | null;
  updatedAt: string;
}
export interface ProjectDTO {
  id: string;
  name: string;
  graph: z.infer<typeof graphSchema>;
  viewport: Viewport | null;
  updatedAt: string;
}
export type NodeStates = Record<string, NodeStateDTO>;

export interface RunResultDTO {
  runId: string | null;
  issues: GraphIssue[];
  nodes: NodeStates;
}

export interface SystemDTO {
  workers: number;
  /** How many of them encode on a video card. */
  gpu: number;
  active: number;
  waiting: number;
}

/* ── Requests ────────────────────────────────────────────────────────────── */

export const viewportSchema = z.object({ x: z.number(), y: z.number(), zoom: z.number() });
export type Viewport = z.infer<typeof viewportSchema>;

const projectName = z.string().trim().min(1, 'Введите название').max(120);
export const createProjectSchema = z.object({ name: projectName });
export const renameProjectSchema = z.object({ name: projectName });
export const saveGraphSchema = z.object({ graph: graphSchema, viewport: viewportSchema.nullable() });
export const startRunSchema = z.object({
  /** Nodes to bring up to date together with their ancestors. Empty means the whole graph. */
  targets: z.array(z.string()).max(500).default([]),
  /** Ignore the cache for the targets themselves. */
  force: z.boolean().default(false),
});
export const MAX_UPLOAD_BYTES = 5 * 1024 ** 3;
export const createAssetSchema = z.object({
  name: z.string().trim().min(1).max(255),
  size: z.number().int().positive('Файл пустой').max(MAX_UPLOAD_BYTES, 'Файл больше 5 ГБ'),
});

/* ── Live events ─────────────────────────────────────────────────────────── */

/** Redis Pub/Sub → API → WebSocket. The API adds presigned URLs on the way through. */
export type ProjectEvent =
  | { type: 'job'; projectId: string; job: JobDTO }
  | { type: 'asset'; projectId: string; asset: AssetDTO }
  | { type: 'run'; projectId: string; runId: string; status: RunStatus };
