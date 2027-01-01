/**
 * Brings projects back from the versions DC0 keeps. A project that is still here is never written
 * over: its older state comes back as a copy next to it.
 */
import { createWriteStream } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  archiveKey, characterPhotos, characterPrefix, characters, db, dc0Connection, dc0Files, dc0Message, dc0Outbox, dc0Reader,
  mediaAssets, mimeOf, models, projects, queue, saveNode, storage, superProjects,
} from '@remppeg/infra';
import { NodeError } from '@remppeg/node-sdk';
import type { StoredManifest } from '@remppeg/nodes';
import { DC0_TABLES, type Dc0BackupDTO, type Dc0DTO } from '@remppeg/protocol';
import type { Reader } from 'dc0-connect';
import { eq } from 'drizzle-orm';
import { renameIds, snapshotHash, snapshotSchema, type Snapshot } from './dc0-snapshot.ts';
import { snapshotOf } from './dc0-send.ts';
import { announceGraph, assetPrefix } from './store.ts';

const VERSIONS_SHOWN = 20;

async function reader(): Promise<Reader> {
  const connection = await dc0Connection();
  const found = connection && (await dc0Reader(connection));
  if (!found) throw new NodeError('Чтобы читать бэкапы, добавьте ключ материализатора DC0');
  return found;
}

export async function listBackups(): Promise<Dc0BackupDTO[]> {
  const source = await reader();
  const here = new Set((await db.select({ id: projects.id }).from(projects)).map((row) => row.id));
  const found = new Map<string, Dc0BackupDTO>();
  const rows = source.rows(DC0_TABLES.backups, {
    select: ['project_id', 'name', 'saved_at', 'nodes'], orderBy: '_received_at_desc', pageSize: 1000, maxRows: 20_000,
  });
  // The newest come first, so the first row of a project names it.
  for await (const row of rows) {
    const projectId = String(row.project_id);
    let project = found.get(projectId);
    if (!project) found.set(projectId, project = { projectId, name: String(row.name), exists: here.has(projectId), versions: [] });
    const id = String(row._id);
    if (project.versions.length < VERSIONS_SHOWN && !project.versions.some((version) => version.id === id)) {
      project.versions.push({ id, savedAt: String(row.saved_at), nodes: Number(row.nodes) });
    }
  }
  return [...found.values()];
}

/** The state of restoring lives in the process: after a restart it is simply started again. */
let state: Dc0DTO['restore'] = null;
export const restoreState = () => state;

interface StoredRow {
  name: string;
  link: string;
}

/** The files of a snapshot that DC0 has, by the content they are named by. */
async function fileRows(source: Reader, keys: string[]): Promise<Map<string, StoredRow>> {
  const found = new Map<string, StoredRow>();
  for (let from = 0; from < keys.length; from += 100) {
    const { rows } = await source.read(DC0_TABLES.files, { select: ['key', 'name', 'file'], where: { key_in: keys.slice(from, from + 100) }, limit: 1000 });
    for (const row of rows) found.set(String(row.key), { name: String(row.name), link: String(row.file) });
  }
  return found;
}

/** Downloads a file, makes sure it is the one that was asked for, and stores it under `s3Key`. */
async function bringFile(source: Reader, key: string, row: StoredRow, s3Key: string): Promise<number> {
  const dir = await mkdtemp(join(tmpdir(), 'dc0-'));
  try {
    const path = join(dir, 'file');
    const response = await source.download(row.link);
    await pipeline(Readable.fromWeb(response.body as never), createWriteStream(path));
    const hash = new Bun.CryptoHasher('sha256');
    for await (const chunk of Bun.file(path).stream()) hash.update(chunk);
    if (hash.digest('hex') !== key) throw new NodeError(`Файл «${row.name}» пришёл из DC0 повреждённым`);
    await storage.upload(path, s3Key, mimeOf(s3Key));
    return Bun.file(path).size;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Returns the id of the project and the names of the files that could not be brought back. */
async function restoreSnapshot(source: Reader, snapshot: Snapshot): Promise<{ id: string; missing: string[] }> {
  const original = snapshot.project.id;
  const [taken] = await db.select({ id: projects.id }).from(projects).where(eq(projects.id, original));
  const id = taken ? crypto.randomUUID() : original;
  const missing: string[] = [];

  const keys = [...new Set([
    ...snapshot.assets.map((asset) => asset.key),
    ...snapshot.characters.flatMap((character) => character.photos.map((photo) => photo.key)),
    ...snapshot.archives,
  ])];
  const stored = await fileRows(source, keys);
  /** False when DC0 never got the file; the rest of the project comes back without it. */
  const bring = async (key: string, s3Key: string, name: string) => {
    const row = stored.get(key);
    if (!row) {
      missing.push(name);
      return false;
    }
    return bringFile(source, key, row, s3Key);
  };

  for (const sha of snapshot.archives) {
    if (!(await storage.exists(archiveKey(sha)))) await bring(sha, archiveKey(sha), 'архив Remotion');
  }
  for (const manifest of snapshot.models) {
    const [known] = await db.select({ type: models.type }).from(models).where(eq(models.type, manifest.type));
    // The one on this server may be newer.
    if (!known) await saveNode(manifest as unknown as StoredManifest);
  }

  for (const character of snapshot.characters) {
    const [known] = await db.select({ id: characters.id }).from(characters).where(eq(characters.id, character.id));
    if (known) continue;
    await db.insert(characters).values({ id: character.id, name: character.name, description: character.description });
    try {
      for (const photo of character.photos) {
        const s3Key = `${characterPrefix(character.id, photo.id)}/source.${photo.ext}`;
        const size = await bring(photo.key, s3Key, photo.name);
        if (size === false) continue;
        await db.insert(characterPhotos).values({ id: photo.id, characterId: character.id, name: photo.name, view: photo.view, size, s3Key, status: 'processing' });
        await queue.add('character.ingest', { photoId: photo.id }, { jobId: `photo-${photo.id}` });
      }
    } catch (error) {
      // Left half made, it would be taken for restored on the next attempt.
      await db.delete(characters).where(eq(characters.id, character.id));
      await storage.removePrefix(characterPrefix(character.id));
      throw error;
    }
  }

  const folder = snapshot.superProject;
  if (folder) await db.insert(superProjects).values(folder).onConflictDoNothing();

  // A copy gets files of its own: the ones of the original are deleted together with it.
  const ids = new Map(taken ? snapshot.assets.map((asset) => [asset.id, crypto.randomUUID()]) : []);
  const graph = renameIds(snapshot.project.graph, ids);
  const name = taken ? `${snapshot.project.name.slice(0, 60)} (из бэкапа)` : snapshot.project.name;
  await db.insert(projects).values({
    id, name, graphJson: graph, viewport: snapshot.project.viewport, role: snapshot.project.role, superProjectId: folder?.id ?? null,
  });
  try {
    for (const asset of snapshot.assets) {
      const assetId = ids.get(asset.id) ?? asset.id;
      const s3Key = `${assetPrefix(id, assetId)}/source.${asset.ext}`;
      const size = await bring(asset.key, s3Key, asset.name);
      if (size === false) continue;
      await db.insert(mediaAssets).values({ id: assetId, projectId: id, name: asset.name, size, s3Key, status: 'processing' });
      await queue.add('asset.ingest', { assetId }, { jobId: `asset-${assetId}` });
    }
  } catch (error) {
    // Half a project would pass for a restored one.
    await db.delete(projects).where(eq(projects.id, id));
    await storage.removePrefix(assetPrefix(id));
    throw error;
  }
  await announceGraph(id);
  return { id, missing };
}

/** Starts restoring the chosen versions; `restoreState()` tells how it goes. */
export async function startRestore(versions: string[]): Promise<void> {
  if (state?.running) throw new NodeError('Восстановление уже идёт');
  const total = versions.length;
  state = { running: true, done: 0, total, restored: 0, error: null };
  const source = await reader().catch((error) => {
    state = null;
    throw error;
  });

  void (async () => {
    const problems: string[] = [];
    for (const version of versions) {
      try {
        const { rows } = await source.read(DC0_TABLES.backups, { select: ['snapshot'], where: { _id_in: [version] }, limit: 1 });
        const parsed = snapshotSchema.safeParse(rows[0]?.snapshot);
        if (!parsed.success) throw new NodeError(rows[0] ? 'Эта версия записана в неизвестном формате' : 'Версия не найдена в DC0');
        const { id, missing } = await restoreSnapshot(source, parsed.data);
        if (missing.length > 0) problems.push(`«${parsed.data.project.name}»: нет файлов ${missing.join(', ')}`);
        state = { ...state!, restored: state!.restored + 1 };
        await remember(id);
      } catch (error) {
        console.error('dc0: restoring failed', error);
        problems.push(dc0Message(error));
      }
      state = { ...state!, done: state!.done + 1 };
    }
    state = { ...state!, running: false, error: problems.join('. ') || null };
  })();
}

/**
 * Marks a restored project as saved, so that it does not become a new version of itself. While its
 * files are being prepared it has no state yet, and it is saved once more when they are ready.
 */
async function remember(projectId: string): Promise<void> {
  const [project] = await db.select().from(projects).where(eq(projects.id, projectId));
  const current = project && (await snapshotOf(project));
  if (!current) return;
  for (const key of current.files.keys()) await db.insert(dc0Files).values({ key }).onConflictDoNothing();
  const values = { state: 'sent' as const, sentHash: snapshotHash(current.snapshot), sentAt: new Date() };
  await db.insert(dc0Outbox)
    .values({ key: `project:${projectId}`, kind: 'project', projectId, ...values })
    .onConflictDoUpdate({ target: dc0Outbox.key, set: values });
}
