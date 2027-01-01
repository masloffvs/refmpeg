/**
 * Sends to DC0 what has to go there: rendered results and the states of projects with their files.
 * It runs beside the API, so a DC0 that is slow or away never holds up the editor or a render.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  archiveKey, characterPhotos, characters, db, dc0Connection, dc0Files, dc0Message, dc0Outbox, dc0Publisher, dc0Settings,
  loadModels, mediaAssets, mimeOf, models, projects, redis, storage, superProjects, type Dc0OutboxRow, type ProjectRow,
} from '@remppeg/infra';
import { isMediaArtifact, NodeError } from '@remppeg/node-sdk';
import { sha256 } from '@remppeg/node-sdk/hash';
import { registry } from '@remppeg/nodes';
import { DC0_TABLES } from '@remppeg/protocol';
import { Dc0Error, type Publisher } from 'dc0-connect';
import { and, asc, eq, inArray, lte, notInArray } from 'drizzle-orm';
import { extensionOf, paramStrings, settled, snapshotHash, type Snapshot } from './dc0-snapshot.ts';

/** The largest file DC0 takes. */
const MAX_FILE = 1024 * 1024 * 1024;
const UPLOAD_TIMEOUT = 30 * 60_000;

interface LocalFile {
  s3Key: string;
  name: string;
}

/** What a project is now, and where the bytes of the files it names lie. Null while a file of it is still being prepared. */
export async function snapshotOf(project: ProjectRow): Promise<{ snapshot: Snapshot; files: Map<string, LocalFile> } | null> {
  const files = new Map<string, LocalFile>();
  const assetRows = await db.select().from(mediaAssets).where(eq(mediaAssets.projectId, project.id)).orderBy(asc(mediaAssets.createdAt), asc(mediaAssets.id));
  if (assetRows.some((row) => row.status === 'processing')) return null;
  const assets = assetRows.flatMap((row) => {
    if (row.status !== 'ready' || !row.metadataJson) return [];
    const { hash } = row.metadataJson;
    files.set(hash, { s3Key: row.s3Key, name: row.name });
    return [{ id: row.id, name: row.name, key: hash, ext: extensionOf(row.s3Key) }];
  });

  const named = [...paramStrings(project.graphJson)].filter((value) => /^[0-9a-f-]{36}$/.test(value));
  const characterRows = named.length === 0 ? [] : await db.select().from(characters).where(inArray(characters.id, named)).orderBy(asc(characters.id));
  const photoRows = characterRows.length === 0 ? [] : await db.select().from(characterPhotos)
    .where(inArray(characterPhotos.characterId, characterRows.map((row) => row.id)))
    .orderBy(asc(characterPhotos.createdAt), asc(characterPhotos.id));
  if (photoRows.some((row) => row.status === 'processing')) return null;

  const types = [...new Set(project.graphJson.nodes.map((node) => node.type))];
  const modelRows = types.length === 0 ? [] : await db.select().from(models).where(inArray(models.type, types)).orderBy(asc(models.type));
  const archives = modelRows.flatMap(({ manifest }) => {
    if (!('archive' in manifest)) return [];
    files.set(manifest.archive, { s3Key: archiveKey(manifest.archive), name: `${manifest.name}.zip` });
    return [manifest.archive];
  });
  const [folder] = project.superProjectId
    ? await db.select().from(superProjects).where(eq(superProjects.id, project.superProjectId))
    : [];

  return {
    files,
    snapshot: {
      version: 1,
      project: { id: project.id, name: project.name, role: project.role, graph: project.graphJson, viewport: project.viewport },
      superProject: folder ? { id: folder.id, name: folder.name } : null,
      assets,
      characters: characterRows.map((character) => ({
        id: character.id,
        name: character.name,
        description: character.description,
        photos: photoRows.flatMap((photo) => {
          if (photo.characterId !== character.id || photo.status !== 'ready' || !photo.artifact) return [];
          const { hash, s3Key } = photo.artifact;
          files.set(hash, { s3Key, name: photo.name });
          return [{ id: photo.id, view: photo.view, name: photo.name, key: hash, ext: extensionOf(s3Key) }];
        }),
      })),
      models: modelRows.map((row) => row.manifest as unknown as Snapshot['models'][number]),
      archives,
    },
  };
}

/** Hands a stored file to `send` as a file on this machine. */
async function withLocalCopy<T>({ s3Key, name }: LocalFile, send: (path: string, size: number) => Promise<T>): Promise<T> {
  if (!(await storage.exists(s3Key))) throw new NodeError(`Файл «${name}» уже удалён из хранилища`);
  const size = await storage.size(s3Key);
  if (size > MAX_FILE) throw new NodeError(`Файл «${name}» больше 1 ГБ: DC0 такие не принимает`);
  const dir = await mkdtemp(join(tmpdir(), 'dc0-'));
  try {
    const path = join(dir, `file.${extensionOf(s3Key)}`);
    await storage.download(s3Key, path);
    return await send(path, size);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const upload = (publisher: Publisher, path: string, name: string, type: string) =>
  publisher.uploadFile(path, { name, type, signal: AbortSignal.timeout(UPLOAD_TIMEOUT) });

/** A file of a backup, unless DC0 has it. Returns why it cannot be sent at all. */
async function sendFile(publisher: Publisher, key: string, local: LocalFile): Promise<string | null> {
  const [known] = await db.select().from(dc0Files).where(eq(dc0Files.key, key));
  if (known) return null;
  try {
    await withLocalCopy(local, async (path, size) => {
      const mime = mimeOf(local.s3Key);
      const { file } = await upload(publisher, path, local.name, mime);
      await publisher.send(DC0_TABLES.files, { _id: key, key, name: local.name, mime, size, file });
    });
  } catch (error) {
    if (error instanceof NodeError) return error.message;
    // A limit on the way to DC0 that is lower than its own must not keep the graph from being saved.
    if (error instanceof Dc0Error && error.status === 413) return `DC0 не принял файл «${local.name}»: он больше лимита на её стороне`;
    throw error;
  }
  await db.insert(dc0Files).values({ key }).onConflictDoNothing();
  return null;
}

/** Retrying cannot help: DC0 has looked at it and said no. */
const hopeless = (error: unknown) =>
  error instanceof NodeError || (error instanceof Dc0Error && [400, 413, 422].includes(error.status ?? 0));
/** It is not about this row: DC0 is away, or does not take the key. The rest would fare the same. */
const unreachable = (error: unknown) =>
  error instanceof Dc0Error && (error.status === undefined || [401, 403, 404].includes(error.status) || error.status >= 500);

async function failed(row: Pick<Dc0OutboxRow, 'key' | 'attempts'>, error: unknown) {
  const attempts = row.attempts + 1;
  await db.update(dc0Outbox).set({
    attempts,
    state: hopeless(error) ? 'failed' : 'pending',
    errorMessage: dc0Message(error),
    nextAt: new Date(Date.now() + Math.min(3600, 15 * 2 ** Math.min(attempts, 10)) * 1000),
  }).where(eq(dc0Outbox.key, row.key));
}

const sentNow = () => db.update(dc0Settings).set({ lastSentAt: new Date(), errorMessage: null });

async function saveProject(publisher: Publisher, project: ProjectRow, known: Dc0OutboxRow | undefined, now: boolean) {
  const current = await snapshotOf(project);
  if (!current) return;
  const hash = snapshotHash(current.snapshot);
  const key = `project:${project.id}`;
  // Saved already, but without some of its files: they are tried again when their time comes.
  const incomplete = known?.sentHash === hash && known.state === 'failed';
  if (incomplete && !now && known.nextAt.getTime() > Date.now()) return;
  if (known?.sentHash === hash && !incomplete) {
    // Changed and changed back: nothing is left to send.
    if (known.state !== 'sent') await db.update(dc0Outbox).set({ state: 'sent', errorMessage: null }).where(eq(dc0Outbox.key, key));
    return;
  }
  if (!now && !incomplete && !settled(project.updatedAt, known?.sentAt ?? null, Date.now())) return;

  await db.insert(dc0Outbox).values({ key, kind: 'project', projectId: project.id }).onConflictDoNothing();
  const row = known ?? { key, attempts: 0 };
  try {
    // The files first: a saved state must not name what is not there yet.
    const missing: string[] = [];
    for (const [fileKey, local] of current.files) {
      const why = await sendFile(publisher, fileKey, local);
      if (why) missing.push(why);
    }
    const saved = new Date();
    await publisher.send(DC0_TABLES.backups, {
      // The same state saved again replaces itself instead of piling up.
      _id: sha256(`${project.id}:${hash}`),
      project_id: project.id,
      name: project.name,
      saved_at: saved,
      nodes: project.graphJson.nodes.length,
      snapshot: current.snapshot,
    });
    // The graph is saved even when one of its files is not.
    await db.update(dc0Outbox).set({
      state: missing.length > 0 ? 'failed' : 'sent',
      sentHash: hash,
      sentAt: saved,
      attempts: 0,
      errorMessage: missing.join('. ') || null,
      nextAt: new Date(Date.now() + (missing.length > 0 ? 3_600_000 : 0)),
    }).where(eq(dc0Outbox.key, key));
    await sentNow();
  } catch (error) {
    await failed(row, error);
    // Refused as a whole: what was saved before is not what the project is now.
    if (hopeless(error)) await db.update(dc0Outbox).set({ sentHash: null }).where(eq(dc0Outbox.key, key));
    throw error;
  }
}

async function saveProjects(publisher: Publisher, now: boolean): Promise<void> {
  const all = await db.select().from(projects);
  // A deleted project keeps its versions in DC0, and nothing of it waits here any more.
  await db.delete(dc0Outbox).where(and(
    eq(dc0Outbox.kind, 'project'),
    all.length > 0 ? notInArray(dc0Outbox.projectId, all.map((project) => project.id)) : undefined,
  ));
  const rows = new Map((await db.select().from(dc0Outbox).where(eq(dc0Outbox.kind, 'project'))).map((row) => [row.projectId, row]));
  for (const project of all) {
    const known = rows.get(project.id);
    // Backing off after an attempt that did not get through. A state that is saved without some files is
    // not one of those: a newer state of it must not wait for them.
    const backingOff = known && (known.state === 'pending' || (known.state === 'failed' && !known.sentHash));
    if (!now && backingOff && known.nextAt.getTime() > Date.now()) continue;
    try {
      await saveProject(publisher, project, known, now);
    } catch (error) {
      if (unreachable(error)) throw error;
      console.error(`dc0: project ${project.id} is not saved`, dc0Message(error));
    }
  }
}

async function sendRender(publisher: Publisher, row: Dc0OutboxRow): Promise<void> {
  const render = row.render!;
  const [project] = await db.select({ name: projects.name }).from(projects).where(eq(projects.id, row.projectId));
  await loadModels([render.nodeType]);
  const node = registry.get(render.nodeType)?.meta.title ?? render.nodeType;
  const { artifact } = render;
  const about = {
    _id: row.key,
    project_id: row.projectId,
    project: project?.name ?? 'Удалённый проект',
    node_id: render.nodeId,
    node,
    node_type: render.nodeType,
    output: render.output,
    kind: artifact.kind,
    rendered_at: render.renderedAt,
  };
  if (artifact.kind === 'number' || artifact.kind === 'string') {
    await publisher.send(DC0_TABLES.renders, { ...about, value: artifact.value });
  } else if (isMediaArtifact(artifact)) {
    const name = `${(project?.name ?? 'remppeg').replace(/[\\/:*?"<>|\r\n]+/g, ' ').trim()} — ${node}.${extensionOf(artifact.s3Key)}`;
    await withLocalCopy({ s3Key: artifact.s3Key, name }, async (path, size) => {
      const { file } = await upload(publisher, path, name, artifact.mimeType);
      await publisher.send(DC0_TABLES.renders, {
        ...about, file, name, size,
        duration: artifact.info.duration, width: artifact.info.width, height: artifact.info.height,
      });
    });
  }
  await db.update(dc0Outbox).set({ state: 'sent', sentAt: new Date(), errorMessage: null }).where(eq(dc0Outbox.key, row.key));
  await sentNow();
}

async function sendRenders(publisher: Publisher): Promise<void> {
  const due = await db.select().from(dc0Outbox)
    .where(and(eq(dc0Outbox.kind, 'render'), eq(dc0Outbox.state, 'pending'), lte(dc0Outbox.nextAt, new Date())))
    .orderBy(asc(dc0Outbox.createdAt))
    .limit(20);
  for (const row of due) {
    try {
      await sendRender(publisher, row);
    } catch (error) {
      await failed(row, error);
      if (unreachable(error)) throw error;
      console.error(`dc0: a result of project ${row.projectId} is not sent`, dc0Message(error));
    }
  }
}

const LOCK = 'remppeg:dc0:lock';

/** One round. `now` sends changed projects without waiting for the editing to stop. */
async function round(now: boolean): Promise<void> {
  const connection = await dc0Connection();
  if (!connection) return;
  // One API process at a time, whatever their number.
  const token = crypto.randomUUID();
  if (!(await redis.set(LOCK, token, 'PX', 60_000, 'NX'))) return;
  const renew = setInterval(() => void redis.pexpire(LOCK, 60_000).catch(() => {}), 15_000);
  try {
    const publisher = await dc0Publisher(connection);
    // Renders first: they are what somebody waits for.
    if (connection.renders) await sendRenders(publisher);
    if (connection.backups) await saveProjects(publisher, now);
  } catch (error) {
    await db.update(dc0Settings).set({ errorMessage: dc0Message(error) });
  } finally {
    clearInterval(renew);
    if ((await redis.get(LOCK)) === token) await redis.del(LOCK);
  }
}

let running: Promise<void> = Promise.resolve();
let busy = false;
let again = false;

/** Starts a round unless one is going on; a request for one during it is not lost. */
export function sendToDc0(now = false): void {
  again ||= now;
  if (busy) return;
  busy = true;
  running = (async () => {
    do {
      const immediate = again;
      again = false;
      await round(immediate);
    } while (again);
  })()
    .catch((error) => console.error('dc0: sending failed', error))
    .finally(() => (busy = false));
}

/** Lets a round that has started finish before the process goes away. */
export const dc0Idle = () => running;

/** What was refused is tried once more, and nothing waits for its turn any longer. */
export async function retryDc0(): Promise<void> {
  await db.update(dc0Outbox).set({ attempts: 0, nextAt: new Date() }).where(inArray(dc0Outbox.state, ['pending', 'failed']));
  // A project keeps its state: a failed one that has a saved graph still lacks files.
  await db.update(dc0Outbox).set({ state: 'pending' }).where(and(eq(dc0Outbox.kind, 'render'), eq(dc0Outbox.state, 'failed')));
  sendToDc0(true);
}
