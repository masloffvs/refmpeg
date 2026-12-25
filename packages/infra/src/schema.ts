import type { Artifact, Graph, MediaArtifact, MediaKind } from '@remppeg/node-sdk';
import type { AssetStatus, JobStatus, RunStatus, Viewport } from '@remppeg/protocol';
import { sql } from 'drizzle-orm';
import {
  bigint, boolean, index, integer, jsonb, pgTable, real, text, timestamp, uuid,
} from 'drizzle-orm/pg-core';

export type Outputs = Record<string, Artifact>;
/** Where a job input comes from: known while planning, or produced by a job of the same run. */
export type Binding = { artifact: Artifact } | { jobId: string; output: string };

const id = () => uuid('id').primaryKey().defaultRandom();
const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();

export const projects = pgTable('projects', {
  id: id(),
  name: text('name').notNull(),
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
    /** Skip the cache lookup and render again. */
    force: boolean('force').notNull().default(false),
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

export const nodeCache = pgTable('node_cache', {
  inputHash: text('input_hash').primaryKey(),
  nodeType: text('node_type').notNull(),
  /** First media output; null for nodes that only produce numbers or strings. */
  s3Key: text('s3_key'),
  metadataJson: jsonb('metadata_json').$type<{ outputs: Outputs }>().notNull(),
  createdAt: createdAt(),
});

export type JobRow = typeof jobs.$inferSelect;
export type AssetRow = typeof mediaAssets.$inferSelect;
export type ProjectRow = typeof projects.$inferSelect;
