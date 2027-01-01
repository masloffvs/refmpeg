import {
  characterViewSchema, graphSchema, type Artifact, type CharacterView, type GraphIssue, type MediaKind,
} from '@remppeg/node-sdk';
import { z } from 'zod';

export * from './dc0.ts';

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
  draft: boolean;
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
  /** The outputs are those of a draft render, or are made from such. */
  draft?: boolean;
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

/* ── Characters ──────────────────────────────────────────────────────────── */

export interface CharacterPhotoDTO {
  id: string;
  view: CharacterView;
  name: string;
  status: AssetStatus;
  error: string | null;
  artifact: ArtifactDTO | null;
}
/** Belongs to no project: every project can use it. */
export interface CharacterDTO {
  id: string;
  name: string;
  description: string;
  updatedAt: string;
  photos: CharacterPhotoDTO[];
}

export const MAX_CHARACTER_PHOTOS = 30;
export const MAX_PHOTO_BYTES = 50 * 1024 ** 2;
const characterName = z.string().trim().min(1, 'Введите имя').max(80);
export const createCharacterSchema = z.object({ name: characterName });
export const updateCharacterSchema = z.object({
  name: characterName.optional(),
  description: z.string().max(4000, 'Описание длиннее 4000 символов').optional(),
});
export const createPhotoSchema = z.object({
  name: z.string().trim().min(1).max(255),
  size: z.number().int().positive('Файл пустой').max(MAX_PHOTO_BYTES, 'Фото больше 50 МБ'),
  view: characterViewSchema,
});
export const completePhotoSchema = z.object({});
export const updatePhotoSchema = z.object({ view: characterViewSchema });

export interface SuperProjectDTO {
  id: string;
  name: string;
  createdAt: string;
}

/** Where a project stands in the chain of its super project: where it begins, or what comes out of it. */
export type ProjectRole = 'entry' | 'final';

export interface ProjectSummaryDTO {
  id: string;
  name: string;
  superProjectId: string | null;
  role: ProjectRole | null;
  nodeCount: number;
  thumbUrl: string | null;
  updatedAt: string;
}
export interface ProjectDTO {
  id: string;
  name: string;
  superProjectId: string | null;
  role: ProjectRole | null;
  graph: z.infer<typeof graphSchema>;
  viewport: Viewport | null;
  updatedAt: string;
}
export type NodeStates = Record<string, NodeStateDTO>;

/** A project that is rendering now, over all its runs that are not over. */
export interface RenderDTO {
  projectId: string;
  /** Nodes that are through, of those this render takes. */
  done: number;
  total: number;
  /** 0–100 over all of them. */
  progress: number;
  draft: boolean;
  /** Titles of the nodes being rendered at this moment. */
  running: string[];
}

export type ReviewStatus = 'pending' | 'approved' | 'rejected';

/** A rendered file that an agent handed to the person to judge. It is a copy that nothing else removes. */
export interface ReviewDTO {
  id: string;
  projectId: string;
  projectName: string;
  superProjectId: string | null;
  nodeId: string;
  title: string;
  /** What the agent said about it. */
  note: string;
  draft: boolean;
  status: ReviewStatus;
  /** What the person said about it. */
  comment: string;
  artifact: ArtifactDTO;
  downloadUrl: string;
  createdAt: string;
  decidedAt: string | null;
}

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

/* ── Media library and disks ─────────────────────────────────────────────── */

export interface MediaItemDTO {
  /** `upload:<asset>` or `render:<hash>`. */
  id: string;
  source: 'upload' | 'render';
  kind: 'video' | 'audio' | 'image' | 'other';
  name: string;
  projectId: string | null;
  projectName: string | null;
  size: number;
  createdAt: string;
  /** Null is the system disk. */
  disk: string | null;
  /** An upload that is on a canvas, or a render that a node shows as its result now. */
  used: boolean;
  /** A render in progress needs it: it cannot be deleted. */
  busy: boolean;
  url: string | null;
  thumbUrl: string | null;
  downloadUrl: string | null;
}

export interface DiskUsageDTO {
  uploads: number;
  renders: number;
  other: number;
}

export interface DiskDTO {
  name: string;
  connected: boolean;
  /** New files are written here. */
  primary: boolean;
  /** A file system of its own, not merely a folder on the system disk. */
  mounted: boolean;
  total: number;
  free: number;
  used: DiskUsageDTO;
}

export interface MoveDTO {
  /** Null is the system disk. */
  to: string | null;
  done: number;
  total: number;
  bytes: number;
  totalBytes: number;
  running: boolean;
  error: string | null;
}

export const cleanupSettingsSchema = z.object({
  /** Remove old renders without being asked. */
  auto: z.boolean(),
  /** Renders older than this go; 0 leaves age out of it. */
  days: z.number().int().min(0).max(365),
  /** And the oldest ones go while the disk has less room than this; 0 leaves room out of it. */
  minFreeGb: z.number().min(0).max(10_000),
});
export type CleanupSettingsDTO = z.infer<typeof cleanupSettingsSchema>;

export interface StorageDTO {
  system: { total: number; free: number; primary: boolean; used: DiskUsageDTO };
  disks: DiskDTO[];
  /** Connected once and not there now. */
  missing: string[];
  settings: CleanupSettingsDTO;
  move: MoveDTO | null;
}

export interface CleanupResultDTO {
  count: number;
  bytes: number;
}

export const cleanupSchema = z.object({
  renders: z.boolean(),
  uploads: z.boolean(),
  olderThanDays: z.number().min(0).max(3650),
  keepUsed: z.boolean(),
  /** Only count what would go. */
  dryRun: z.boolean(),
});
export const deleteMediaSchema = z.object({ ids: z.array(z.string().max(200)).min(1).max(5000) });
export const diskTargetSchema = z.object({ disk: z.string().max(32).nullable() });

/** An update of the server that is going on: the old version still works while it is `building`. */
export interface UpdateDTO {
  phase: 'building' | 'restarting';
  since: string;
}

/* ── Keystore ────────────────────────────────────────────────────────────── */

/** Services whose API keys can be stored. `keys` is the page that issues them. */
export const PROVIDERS = {
  fal: { label: 'fal.ai', keys: 'https://fal.ai/dashboard/keys' },
  gemini: { label: 'Google Gemini', keys: 'https://aistudio.google.com/apikey' },
  openai: { label: 'OpenAI', keys: 'https://platform.openai.com/api-keys' },
  replicate: { label: 'Replicate', keys: 'https://replicate.com/account/api-tokens' },
  huggingface: { label: 'Hugging Face', keys: 'https://huggingface.co/settings/tokens' },
  apipass: { label: 'ApiPass', keys: 'https://apipass.dev/app/api-keys' },
  tooken: { label: 'Tooken', keys: 'https://tooken.club/dashboard/#keys' },
  fishaudio: { label: 'Fish Audio', keys: 'https://fish.audio/app/api-keys' },
  elevenlabs: { label: 'ElevenLabs', keys: 'https://elevenlabs.io/app/settings/api-keys' },
  other: { label: 'Другой сервис', keys: null },
} as const satisfies Record<string, { label: string; keys: string | null }>;
export type ProviderId = keyof typeof PROVIDERS;

export interface KeyDTO {
  id: string;
  /** The last characters. The key itself is never sent back. */
  hint: string;
  /** `resting`: out of money or over the limit, back in rotation at `restUntil`. */
  state: 'unchecked' | 'ok' | 'invalid' | 'resting';
  restUntil: string | null;
  error: string | null;
  lastUsedAt: string | null;
}
export interface KeyAccountDTO {
  id: string;
  provider: ProviderId;
  name: string;
  keys: KeyDTO[];
  /** Null: requests go out directly. The login and the password are never sent back. */
  proxy: {
    address: string;
    exit: { ip: string; country: string | null } | null;
    error: string | null;
  } | null;
}

/* ── Catalogues of neural networks ───────────────────────────────────────── */

export interface CatalogModelDTO {
  provider: 'fal' | 'replicate' | 'huggingface' | 'apipass' | 'tooken';
  /** The name at the provider, e.g. `fal-ai/flux/dev`. */
  model: string;
  title: string;
  description: string;
  category: string;
  imageUrl: string | null;
}
const catalogProvider = z.enum(['fal', 'replicate', 'huggingface', 'apipass', 'tooken']);
export const searchCatalogSchema = z.object({ provider: catalogProvider, query: z.string().trim().max(200).default('') });
export const addModelSchema = z
  .object({ provider: catalogProvider, model: z.string().trim().max(200).regex(/^[\w.-]+(\/[\w.-]+)*$/, 'Нужно имя вида автор/модель') })
  // ApiPass and Tooken have names without a maker in front.
  .refine(({ provider, model }) => provider === 'apipass' || provider === 'tooken' || model.includes('/'), 'Нужно имя вида автор/модель')
  .refine(({ model }) => !model.split('/').some((part) => /^\.+$/.test(part)), 'Нужно имя вида автор/модель');

const accountName = z.string().trim().min(1, 'Введите название').max(60);
const proxyText = z.string().trim().min(1, 'Введите адрес прокси').max(1000);
export const createKeyAccountSchema = z.object({
  provider: z.enum(Object.keys(PROVIDERS) as [ProviderId, ...ProviderId[]]),
  name: accountName,
  proxy: proxyText.nullable().default(null),
});
export const renameKeyAccountSchema = z.object({ name: accountName });
export const setProxySchema = z.object({ proxy: proxyText.nullable() });
export const addKeySchema = z.object({
  key: z.string().trim().min(16, 'Ключ слишком короткий').max(512).regex(/^[\x21-\x7e]+$/, 'В ключе лишние символы'),
});

/* ── Requests ────────────────────────────────────────────────────────────── */

export const viewportSchema = z.object({ x: z.number(), y: z.number(), zoom: z.number() });
export type Viewport = z.infer<typeof viewportSchema>;

const projectName = z.string().trim().min(1, 'Введите название').max(120);
export const createProjectSchema = z.object({ name: projectName, superProjectId: z.uuid().nullable().optional() });
export const superProjectSchema = z.object({ name: projectName });
export const moveProjectSchema = z.object({ superProjectId: z.uuid().nullable() });
export const projectRoleSchema = z.object({ role: z.enum(['entry', 'final']).nullable() });
export const decideReviewSchema = z.object({
  status: z.enum(['pending', 'approved', 'rejected']),
  comment: z.string().trim().max(2000).default(''),
});
export const renameProjectSchema = z.object({ name: projectName });
export const saveGraphSchema = z.object({
  graph: graphSchema,
  viewport: viewportSchema.nullable(),
  /** `graphRevision()` of the graph this one was edited from. A save over another one is refused with 409. */
  base: z.string().max(32).optional(),
});
export const startRunSchema = z.object({
  /** Nodes to bring up to date together with their ancestors. Empty means the whole graph. */
  targets: z.array(z.string()).max(500).default([]),
  /** Ignore the cache for the targets themselves. */
  force: z.boolean().default(false),
  /** No provider is paid: a node that would pay gives a free stand-in, unless it is cached already. */
  draft: z.boolean().default(false),
});
export const MAX_UPLOAD_BYTES = 5 * 1024 ** 3;
/** A call over HTTP with its files: they pass through the memory of the API. */
export const MAX_CALL_BYTES = 512 * 1024 ** 2;

/* ── Calling a project ───────────────────────────────────────────────────── */

export type CallValueDTO =
  | { kind: 'number' | 'string'; value: number | string }
  | { kind: 'video' | 'audio' | 'image'; url: string; mimeType: string; info: unknown };

export interface CallResultDTO {
  /** Null when everything was in the cache and there was nothing to run. */
  runId: string | null;
  statusUrl: string | null;
  status: 'running' | 'completed' | 'error' | 'canceled';
  outputs?: Record<string, CallValueDTO>;
  error?: string;
}
export const createAssetSchema = z.object({
  name: z.string().trim().min(1).max(255),
  size: z.number().int().positive('Файл пустой').max(MAX_UPLOAD_BYTES, 'Файл больше 5 ГБ'),
});

/* ── Remotion projects ───────────────────────────────────────────────────── */

/** An uploaded archive on its way to becoming a node. */
export interface ProjectUploadDTO {
  state: 'uploading' | 'processing' | 'ready' | 'error';
  /** Set when ready: the node type. */
  type?: string | undefined;
  error?: string | undefined;
}
export const createProjectUploadSchema = createAssetSchema;

/* ── Live events ─────────────────────────────────────────────────────────── */

/** Redis Pub/Sub → API → WebSocket. The API adds presigned URLs on the way through. */
export type ProjectEvent =
  | { type: 'job'; projectId: string; job: JobDTO }
  | { type: 'asset'; projectId: string; asset: AssetDTO }
  | { type: 'run'; projectId: string; runId: string; status: RunStatus }
  /** The graph was changed by somebody other than the editor that is listening, e.g. over MCP. */
  | { type: 'graph'; projectId: string };

/** The libraries of sounds and transitions: whether the build has them, and whether their password was entered. */
export interface LicenseDTO {
  present: boolean;
  activated: boolean;
  sounds: number;
  transitions: number;
}
export const activateLicenseSchema = z.object({ password: z.string().min(1).max(200) });
