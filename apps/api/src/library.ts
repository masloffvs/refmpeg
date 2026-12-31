/** The media library: every stored file with what it is for, and the ways to get rid of it or move it. */
import { db, jobs, listDisks, mediaAssets, mimeOf, nodeCache, primaryDisk, projects, redis, runs, storage } from '@remppeg/infra';
import { ownerOf, registry } from '@remppeg/nodes';
import type { CleanupSettingsDTO, MediaItemDTO, MoveDTO, StorageDTO } from '@remppeg/protocol';
import { cleanupSettingsSchema } from '@remppeg/protocol';
import { eq, sql } from 'drizzle-orm';
import { statfs } from 'node:fs/promises';
import { groupFiles, planAutoCleanup, type Group, type Judged } from './library-rules.ts';

export class LibraryError extends Error {}

export interface Item extends Judged {
  group: Group;
  name: string;
  projectId: string | null;
  projectName: string | null;
}

/** Every key mentioned anywhere in a value: the outputs and the bound inputs of jobs. */
function keysIn(value: unknown, into: Set<string>): void {
  if (!value || typeof value !== 'object') return;
  for (const [name, inner] of Object.entries(value)) {
    if (name === 's3Key' && typeof inner === 'string') into.add(inner);
    else keysIn(inner, into);
  }
}

export async function libraryItems(): Promise<Item[]> {
  const [files, projectRows, assetRows, results, active] = await Promise.all([
    storage.list(),
    db.select({ id: projects.id, name: projects.name, graph: projects.graphJson }).from(projects),
    db.select().from(mediaAssets),
    // The newest result of every node of every project.
    db.execute<{ project_id: string; node_id: string; node_type: string; outputs: unknown }>(sql`
      select distinct on (project_id, node_id) project_id, node_id, node_type, outputs_json as outputs
      from ${jobs} where outputs_json is not null order by project_id, node_id, created_at desc`),
    db
      .select({ params: jobs.paramsJson, bindings: jobs.bindingsJson, outputs: jobs.outputsJson })
      .from(jobs)
      .innerJoin(runs, eq(jobs.runId, runs.id))
      .where(eq(runs.status, 'running')),
  ]);
  const projectById = new Map(projectRows.map((project) => [project.id, project]));
  const assetById = new Map(assetRows.map((asset) => [asset.id, asset]));
  const canvas = projectRows.map((project) => JSON.stringify(project.graph)).join('\n');
  const busyKeys = new Set<string>();
  keysIn(active.map((job) => [job.bindings, job.outputs]), busyKeys);
  const busyParams = JSON.stringify(active.map((job) => job.params));

  // Who made each file, and which files nodes show now.
  const made = new Map<string, { projectId: string; type: string }>();
  const shown = new Set<string>();
  for (const result of results) {
    const keys = new Set<string>();
    keysIn(result.outputs, keys);
    const onCanvas = projectById.get(result.project_id)?.graph.nodes.some((node) => node.id === ownerOf(result.node_id));
    for (const key of keys) {
      made.set(key, { projectId: result.project_id, type: result.node_type });
      if (onCanvas) shown.add(key);
    }
  }

  return groupFiles(files).map((group): Item => {
    const keys = group.files.map((file) => file.key);
    const uuid = group.id.slice(group.id.indexOf(':') + 1);
    const asset = group.source === 'upload' ? assetById.get(uuid) : undefined;
    const source = keys.map((key) => made.get(key)).find(Boolean);
    const projectId = asset?.projectId ?? source?.projectId ?? null;
    const title = source ? (registry.get(source.type)?.meta.title ?? source.type) : 'Результат рендера';
    return {
      id: group.id,
      source: group.source,
      size: group.size,
      modified: group.modified,
      disk: (group.main ?? group.files[0]!).disk,
      used: group.source === 'upload' ? !!asset && canvas.includes(uuid) : keys.some((key) => shown.has(key)),
      busy: keys.some((key) => busyKeys.has(key))
        || (group.source === 'upload' && (busyParams.includes(uuid) || asset?.status === 'processing'
          || (asset?.status === 'uploading' && Date.now() - asset.createdAt.getTime() < 24 * 60 * 60 * 1000))),
      group,
      name: group.source === 'upload' ? (asset?.name ?? 'Остаток загрузки') : title,
      projectId,
      projectName: projectId ? (projectById.get(projectId)?.name ?? null) : null,
    };
  });
}

export function toMediaDTO(item: Item): MediaItemDTO {
  const { main, thumb } = item.group;
  const kind = main ? mimeOf(main.key).split('/')[0] : null;
  const extension = main?.key.slice(main.key.lastIndexOf('.')) ?? '';
  const fileName = item.source === 'upload' ? item.name : `${item.name}${extension}`;
  return {
    id: item.id,
    source: item.source,
    kind: kind === 'video' || kind === 'audio' || kind === 'image' ? kind : 'other',
    name: item.name,
    projectId: item.projectId,
    projectName: item.projectName,
    size: item.size,
    createdAt: new Date(item.modified).toISOString(),
    disk: item.disk,
    used: item.used,
    busy: item.busy,
    url: main ? storage.url(main.key) : null,
    thumbUrl: thumb ? storage.url(thumb.key) : null,
    downloadUrl: main ? storage.downloadUrl(main.key, fileName) : null,
  };
}

/** Removes the files and every trace that would still point at them. Busy ones are left alone. */
export async function removeItems(items: readonly Item[]): Promise<{ count: number; bytes: number }> {
  let count = 0;
  let bytes = 0;
  for (const item of items) {
    if (item.busy) continue;
    for (const file of item.group.files) await storage.remove(file.key);
    const mention = `%${item.group.base}%`;
    // The cache forgets first, so that a node renders again instead of pointing at nothing.
    await db.delete(nodeCache).where(sql`${nodeCache.metadataJson}::text like ${mention}`);
    await db.update(jobs).set({ outputsJson: null }).where(sql`${jobs.outputsJson}::text like ${mention}`);
    if (item.source === 'upload') await db.delete(mediaAssets).where(sql`${mediaAssets.s3Key} like ${`${item.group.base}%`}`);
    count += 1;
    bytes += item.size;
  }
  return { count, bytes };
}

/* ── Disks ───────────────────────────────────────────────────────────────── */

const SETTINGS_KEY = 'remppeg:storage';
/** Disks that were connected, to tell one that is gone from one that never was. */
export const KNOWN_DISKS = 'remppeg:disks';

export async function cleanupSettings(): Promise<CleanupSettingsDTO> {
  const stored = cleanupSettingsSchema.safeParse(JSON.parse((await redis.get(SETTINGS_KEY)) ?? 'null'));
  return stored.success ? stored.data : { auto: false, days: 14, minFreeGb: 3 };
}

export const saveCleanupSettings = (settings: CleanupSettingsDTO) => redis.set(SETTINGS_KEY, JSON.stringify(settings));

/** The api's own file system is the one Docker keeps its volumes on, MinIO's included. */
async function systemSpace() {
  const space = await statfs('/');
  return { total: space.blocks * space.bsize, free: space.bavail * space.bsize };
}

let moving: MoveDTO | null = null;

export async function storageState(): Promise<StorageDTO> {
  const [system, disks, files, settings, known, primary] = await Promise.all([
    systemSpace(), listDisks(), storage.list(), cleanupSettings(), redis.smembers(KNOWN_DISKS), primaryDisk(),
  ]);
  const used = (disk: string | null) => {
    const usage = { uploads: 0, renders: 0, other: 0 };
    for (const file of files) {
      if (file.disk !== disk) continue;
      usage[/^(projects|characters)\//.test(file.key) ? 'uploads' : /^(artifacts|reviews)\//.test(file.key) ? 'renders' : 'other'] += file.size;
    }
    return usage;
  };
  const gone = known.filter((name) => !disks.some((disk) => disk.name === name && disk.connected));
  return {
    system: { ...system, primary: primary === null, used: used(null) },
    disks: disks.map((disk) => ({ ...disk, used: used(disk.name) })),
    missing: gone,
    settings,
    move: moving,
  };
}

/** Moves every file to one disk, one by one and in the background. Files of running renders stay for now. */
export async function startMove(to: string | null): Promise<void> {
  if (moving?.running) throw new LibraryError('Перенос уже идёт');
  const state: MoveDTO = { to, done: 0, total: 0, bytes: 0, totalBytes: 0, running: true, error: null };
  moving = state;
  try {
    const items = await libraryItems();
    const busy = new Set(items.filter((item) => item.busy).flatMap((item) => item.group.files.map((file) => file.key)));
    const files = (await storage.list()).filter(
      (file) => file.disk !== to && !busy.has(file.key) && !file.key.startsWith('remotion/uploads/'),
    );
    state.total = files.length;
    state.totalBytes = files.reduce((sum, file) => sum + file.size, 0);
    const room = to === null ? await systemSpace() : (await listDisks()).find((disk) => disk.name === to && disk.connected);
    if (!room) throw new LibraryError('Сначала подключите диск');
    // A little is left over: a full disk breaks more than the move.
    if (state.totalBytes > room.free - 200 * 1024 ** 2) throw new LibraryError('На диске не хватит места для всех файлов');
    void (async () => {
      try {
        for (const file of files) {
          await storage.move(file, to);
          state.done += 1;
          state.bytes += file.size;
        }
      } catch (error) {
        console.error('move failed', error);
        state.error = error instanceof Error ? error.message : String(error);
      } finally {
        state.running = false;
      }
    })();
  } catch (error) {
    state.running = false;
    state.error = error instanceof Error ? error.message : String(error);
    throw error;
  }
}

export async function autoCleanup(): Promise<void> {
  const settings = await cleanupSettings();
  if (!settings.auto || moving?.running) return;
  const disk = await primaryDisk();
  const space = disk === null ? await systemSpace() : (await listDisks()).find((found) => found.name === disk)!;
  const chosen = planAutoCleanup(
    await libraryItems(),
    { days: settings.days, minFree: settings.minFreeGb * 1024 ** 3 },
    { disk, free: space.free },
    Date.now(),
  );
  const { count, bytes } = await removeItems(chosen);
  if (count > 0) console.log(`auto cleanup: ${count} files, ${Math.round(bytes / 1e6)} MB`);
}
