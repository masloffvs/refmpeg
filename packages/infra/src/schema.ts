import type { Artifact, CharacterView, Graph, MediaArtifact, MediaKind } from '@remppeg/node-sdk';
import type { StoredManifest } from '@remppeg/nodes';
import type { AssetStatus, JobStatus, ProjectRole, ProviderId, ReviewStatus, RunStatus, Viewport } from '@remppeg/protocol';
import { relations, sql } from 'drizzle-orm';
import {
  bigint, boolean, index, integer, jsonb, pgTable, real, text, timestamp, uuid,
} from 'drizzle-orm/pg-core';
import type { ProxyExit } from './proxy.ts';

export type Outputs = Record<string, Artifact>;
/** A result of a render, as it waits to be sent to DC0. */
export interface Dc0Render {
  nodeId: string;
  nodeType: string;
  output: string;
  artifact: Artifact;
  renderedAt: string;
}
/** Where a job input comes from: known while planning, or produced by a job of the same run. */
export type Binding = { artifact: Artifact } | { jobId: string; output: string };

const id = () => uuid('id').primaryKey().defaultRandom();
const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();

/** A folder of projects. It changes nothing about how they render or call each other. */
export const superProjects = pgTable('super_projects', {
  id: id(),
  name: text('name').notNull(),
  createdAt: createdAt(),
});

export const projects = pgTable('projects', {
  id: id(),
  name: text('name').notNull(),
  /** Null when it is in no super project; deleting one leaves its projects. */
  superProjectId: uuid('super_project_id').references(() => superProjects.id, { onDelete: 'set null' }),
  role: text('role').$type<ProjectRole>(),
  graphJson: jsonb('graph_json').$type<Graph>().notNull(),
  viewport: jsonb('viewport').$type<Viewport>(),
  createdAt: createdAt(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const mediaAssets = pgTable(
  'media_assets',
  {
    id: id(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    status: text('status').$type<AssetStatus>().notNull().default('uploading'),
    kind: text('kind').$type<MediaKind>(),
    s3Key: text('s3_key').notNull(),
    mimeType: text('mime_type'),
    size: bigint('size', { mode: 'number' }).notNull(),
    duration: real('duration'),
    width: integer('width'),
    height: integer('height'),
    fps: real('fps'),
    /** The full artifact: content hash, probe, thumbnail and proxy keys. */
    metadataJson: jsonb('metadata_json').$type<MediaArtifact>(),
    errorMessage: text('error_message'),
    createdAt: createdAt(),
  },
  (t) => [index('media_assets_project_idx').on(t.projectId)],
);

/** One press of "Run": groups the jobs it created so that they can be cancelled together. */
export const runs = pgTable(
  'runs',
  {
    id: id(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    status: text('status').$type<RunStatus>().notNull().default('running'),
    createdAt: createdAt(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
  },
  (t) => [index('runs_status_idx').on(t.status)],
);

export const jobs = pgTable(
  'jobs',
  {
    id: id(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    runId: uuid('run_id')
      .notNull()
      .references(() => runs.id, { onDelete: 'cascade' }),
    nodeId: text('node_id').notNull(),
    nodeType: text('node_type').notNull(),
    paramsJson: jsonb('params_json').$type<Record<string, unknown>>().notNull(),
    /** Keyed by target handle, e.g. `in:video` or `param:factor`. */
    bindingsJson: jsonb('bindings_json').$type<Record<string, Binding>>().notNull(),
    dependsOn: uuid('depends_on').array().notNull().default(sql`'{}'::uuid[]`),
    /** Waits for somebody else's server, so it goes to a queue of its own. */
    remote: boolean('remote').notNull().default(false),
    /** Skip the cache lookup and render again. */
    force: boolean('force').notNull().default(false),
    /** A draft render: nodes that pay a provider get free stand-ins. */
    draft: boolean('draft').notNull().default(false),
    /** Unknown until every upstream file exists, because it covers their contents. */
    inputHash: text('input_hash'),
    status: text('status').$type<JobStatus>().notNull(),
    progress: real('progress').notNull().default(0),
    outputS3Key: text('output_s3_key'),
    outputsJson: jsonb('outputs_json').$type<Outputs>(),
    errorMessage: text('error_message'),
    worker: text('worker'),
    createdAt: createdAt(),
    startedAt: timestamp('started_at', { withTimezone: true }),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
  },
  (t) => [
    index('jobs_run_idx').on(t.runId),
    index('jobs_latest_idx').on(t.projectId, t.nodeId, t.createdAt.desc()),
  ],
);

/** Rendered files that wait for a person to judge them, or were judged. */
export const reviews = pgTable(
  'reviews',
  {
    id: id(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    nodeId: text('node_id').notNull(),
    output: text('output').notNull(),
    title: text('title').notNull(),
    note: text('note').notNull().default(''),
    draft: boolean('draft').notNull().default(false),
    status: text('status').$type<ReviewStatus>().notNull().default('pending'),
    comment: text('comment').notNull().default(''),
    /** Its keys lie under `reviews/<project>/`: the cache and its cleanup do not reach them. */
    artifact: jsonb('artifact').$type<MediaArtifact>().notNull(),
    createdAt: createdAt(),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
  },
  (t) => [index('reviews_project_idx').on(t.projectId)],
);

/** Made in the character editor and used by any project: they belong to none. */
export const characters = pgTable('characters', {
  id: id(),
  name: text('name').notNull(),
  /** What they look like and who they are, in words. A model is told this along with the photos. */
  description: text('description').notNull().default(''),
  createdAt: createdAt(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const characterPhotos = pgTable(
  'character_photos',
  {
    id: id(),
    characterId: uuid('character_id')
      .notNull()
      .references(() => characters.id, { onDelete: 'cascade' }),
    view: text('view').$type<CharacterView>().notNull().default('other'),
    name: text('name').notNull(),
    status: text('status').$type<AssetStatus>().notNull().default('uploading'),
    /** The upload, and after it is prepared the picture that is really used. */
    s3Key: text('s3_key').notNull(),
    size: bigint('size', { mode: 'number' }).notNull(),
    /** Its keys lie under `characters/<character>/`: the cache and its cleanup do not reach them. */
    artifact: jsonb('artifact').$type<MediaArtifact>(),
    errorMessage: text('error_message'),
    createdAt: createdAt(),
  },
  (t) => [index('character_photos_character_idx').on(t.characterId)],
);

export const nodeCache = pgTable('node_cache', {
  inputHash: text('input_hash').primaryKey(),
  nodeType: text('node_type').notNull(),
  /** First media output; null for nodes that only produce numbers or strings. */
  s3Key: text('s3_key'),
  metadataJson: jsonb('metadata_json').$type<{ outputs: Outputs }>().notNull(),
  createdAt: createdAt(),
});

/** Nodes that are not built in: models from the catalogues and uploaded Remotion projects. */
export const models = pgTable('models', {
  /** The node type, e.g. `fal:fal-ai/flux/dev`. */
  type: text('type').primaryKey(),
  manifest: jsonb('manifest').$type<StoredManifest>().notNull(),
  createdAt: createdAt(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/** A separate budget at a provider: "fal.ai · client A". */
export const keyAccounts = pgTable('key_accounts', {
  id: id(),
  provider: text('provider').$type<ProviderId>().notNull(),
  name: text('name').notNull(),
  /** Every request of the account goes through it. Sealed because of the password inside. */
  proxySealed: text('proxy_sealed'),
  /** The same proxy without the login, for the screen. */
  proxyAddress: text('proxy_address'),
  /** Where it came out at the last check, or why it did not. */
  proxyExit: jsonb('proxy_exit').$type<ProxyExit>(),
  proxyError: text('proxy_error'),
  createdAt: createdAt(),
});

/** Keys of one account take turns. The secret itself never leaves the server. */
export const apiKeys = pgTable(
  'api_keys',
  {
    id: id(),
    accountId: uuid('account_id')
      .notNull()
      .references(() => keyAccounts.id, { onDelete: 'cascade' }),
    /** AES-256-GCM, opened with the master key from the `keystore` volume. */
    sealed: text('sealed').notNull(),
    fingerprint: text('fingerprint').notNull().unique(),
    /** The last characters, to recognise the key by. */
    hint: text('hint').notNull(),
    state: text('state').$type<'unchecked' | 'ok' | 'invalid'>().notNull().default('unchecked'),
    /** Out of money or over the rate limit until then. */
    restUntil: timestamp('rest_until', { withTimezone: true }),
    errorMessage: text('error_message'),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index('api_keys_account_idx').on(t.accountId)],
);

/** The connection to DC0: one row, or none while it is not set up. */
export const dc0Settings = pgTable('dc0_settings', {
  id: text('id').primaryKey(),
  url: text('url').notNull(),
  /** Sealed like the API keys. */
  projectKeySealed: text('project_key_sealed').notNull(),
  projectKeyHint: text('project_key_hint').notNull(),
  materializerKeySealed: text('materializer_key_sealed'),
  materializerKeyHint: text('materializer_key_hint'),
  renders: boolean('renders').notNull(),
  backups: boolean('backups').notNull(),
  /** Why the last attempt did not go through. */
  errorMessage: text('error_message'),
  lastSentAt: timestamp('last_sent_at', { withTimezone: true }),
});

/** What goes to DC0: a row per rendered result and one per project, whose latest state was or has to be sent. */
export const dc0Outbox = pgTable(
  'dc0_outbox',
  {
    key: text('key').primaryKey(),
    kind: text('kind').$type<'render' | 'project'>().notNull(),
    /** No foreign key: what was rendered is still sent after its project is deleted. */
    projectId: uuid('project_id').notNull(),
    render: jsonb('render').$type<Dc0Render>(),
    /** Of the state of a project that DC0 has. */
    sentHash: text('sent_hash'),
    state: text('state').$type<'pending' | 'sent' | 'failed'>().notNull().default('pending'),
    attempts: integer('attempts').notNull().default(0),
    errorMessage: text('error_message'),
    nextAt: timestamp('next_at', { withTimezone: true }).notNull().defaultNow(),
    sentAt: timestamp('sent_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index('dc0_outbox_due_idx').on(t.state, t.nextAt)],
);

/** Files that DC0 already has, so that each is uploaded once. */
export const dc0Files = pgTable('dc0_files', {
  key: text('key').primaryKey(),
  sentAt: timestamp('sent_at', { withTimezone: true }).notNull().defaultNow(),
});

export const keyAccountRelations = relations(keyAccounts, ({ many }) => ({ keys: many(apiKeys) }));
export const apiKeyRelations = relations(apiKeys, ({ one }) => ({
  account: one(keyAccounts, { fields: [apiKeys.accountId], references: [keyAccounts.id] }),
}));

export type Dc0SettingsRow = typeof dc0Settings.$inferSelect;
export type Dc0OutboxRow = typeof dc0Outbox.$inferSelect;
export type CharacterRow = typeof characters.$inferSelect;
export type CharacterPhotoRow = typeof characterPhotos.$inferSelect;
export type KeyAccountRow = typeof keyAccounts.$inferSelect;
export type ApiKeyRow = typeof apiKeys.$inferSelect;
export type JobRow = typeof jobs.$inferSelect;
export type AssetRow = typeof mediaAssets.$inferSelect;
export type ProjectRow = typeof projects.$inferSelect;
export type ReviewRow = typeof reviews.$inferSelect;
export type SuperProjectRow = typeof superProjects.$inferSelect;
