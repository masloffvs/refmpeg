/**
 * Extra disks of the server. Each folder under DISKS_DIR is one, usually the mount point of a disk.
 * A folder is used once it is connected, which leaves a mark in it: a disk that is not mounted
 * leaves an empty folder behind, without the mark, and nothing is written there.
 * Files keep the keys they have in the storage, at `<disk>/files/<key>`.
 */
import { mkdir, readdir, readFile, rename, rm, stat, statfs, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

export const MARK = '.remppeg-volume';
export const disksDir = () => process.env.DISKS_DIR || '/disks';
const NAME = /^[a-z0-9][a-z0-9_-]{0,31}$/i;

export interface Disk {
  name: string;
  connected: boolean;
  /** New files are written here. */
  primary: boolean;
  /** A file system of its own, not merely a folder on the system disk. */
  mounted: boolean;
  total: number;
  free: number;
}

export interface StoredFile {
  key: string;
  size: number;
  /** Milliseconds since 1970. */
  modified: number;
}

export class DiskError extends Error {}

const exists = (path: string) => stat(path).then(() => true, () => false);

/** Keys are made by the server, but nothing may ever lead out of the folder of a disk. */
function safe(key: string): string {
  if (!key || key.startsWith('/') || key.includes('\\') || key.includes('\0') || key.split('/').includes('..')) {
    throw new DiskError(`Недопустимое имя файла: ${key}`);
  }
  return key;
}

export const filePath = (root: string, disk: string, key: string) => join(root, disk, 'files', safe(key));

async function names(root: string): Promise<string[]> {
  const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
  return entries.filter((entry) => entry.isDirectory() && NAME.test(entry.name)).map((entry) => entry.name).sort();
}

async function readMark(root: string, name: string): Promise<{ primary: boolean } | null> {
  const text = await readFile(join(root, name, MARK), 'utf8').catch(() => null);
  if (text === null) return null;
  try {
    return { primary: JSON.parse(text).primary === true };
  } catch {
    return { primary: false };
  }
}

export async function listDisks(root = disksDir()): Promise<Disk[]> {
  const device = await stat(root).then((info) => info.dev, () => null);
  return Promise.all(
    (await names(root)).map(async (name) => {
      const path = join(root, name);
      const [mark, info, space] = await Promise.all([readMark(root, name), stat(path), statfs(path)]);
      return {
        name,
        connected: mark !== null,
        primary: mark?.primary ?? false,
        mounted: info.dev !== device,
        total: space.blocks * space.bsize,
        free: space.bavail * space.bsize,
      };
    }),
  );
}

async function mark(root: string, name: string, primary: boolean): Promise<void> {
  try {
    await mkdir(join(root, name, 'files'), { recursive: true });
    await writeFile(join(root, name, MARK), JSON.stringify({ primary }));
  } catch (error) {
    if (['EACCES', 'EPERM', 'EROFS'].includes((error as NodeJS.ErrnoException).code ?? '')) {
      throw new DiskError(`Нет прав на запись. На сервере: sudo chown 1000:1000 <папка диска «${name}»>`);
    }
    throw error;
  }
}

async function existing(root: string, name: string): Promise<Disk> {
  const disk = (await listDisks(root)).find((disk) => disk.name === name);
  if (!disk) throw new DiskError(`Диска «${name}» нет на сервере`);
  return disk;
}

export async function connectDisk(name: string, root = disksDir()): Promise<void> {
  const disk = await existing(root, name);
  await mark(root, name, disk.primary);
}

/** Only an empty disk can be let go: what is left on it would no longer be found by the editor's people. */
export async function disconnectDisk(name: string, root = disksDir()): Promise<void> {
  await existing(root, name);
  if ((await walk(join(root, name, 'files'))).length > 0) throw new DiskError('На диске ещё есть файлы: сначала перенесите или удалите их');
  await rm(join(root, name, MARK), { force: true });
  await rm(join(root, name, 'files'), { recursive: true, force: true });
}

/** `null` sends new files to the system disk. */
export async function setPrimary(name: string | null, root = disksDir()): Promise<void> {
  if (name !== null && !(await existing(root, name)).connected) throw new DiskError('Сначала подключите диск');
  for (const disk of await listDisks(root)) {
    if (disk.connected && disk.primary !== (disk.name === name)) await mark(root, disk.name, disk.name === name);
  }
}

export async function primaryDisk(root = disksDir()): Promise<string | null> {
  for (const name of await names(root)) if ((await readMark(root, name))?.primary) return name;
  return null;
}

/** The disk that holds the file, if any does. */
export async function findFile(key: string, root = disksDir()): Promise<{ disk: string; path: string } | null> {
  for (const disk of await names(root)) {
    const path = filePath(root, disk, key);
    if (await exists(path)) return { disk, path };
  }
  return null;
}

/** Appears under its name only when it is whole. `source` is the content, or what writes it to a path. */
export async function writeToDisk(disk: string, key: string, source: Blob | ((path: string) => Promise<void>), root = disksDir()): Promise<void> {
  const path = filePath(root, disk, key);
  const part = `${path}.part-${crypto.randomUUID()}`;
  await mkdir(dirname(path), { recursive: true });
  try {
    if (typeof source === 'function') await source(part);
    else await Bun.write(part, source);
    await rename(part, path);
  } finally {
    await rm(part, { force: true });
  }
}

/** A prefix that ends with a slash is a folder; anything else is one file. */
export async function removeFromDisks(prefix: string, root = disksDir()): Promise<void> {
  await Promise.all((await names(root)).map((disk) => rm(filePath(root, disk, prefix), { recursive: true, force: true })));
}

async function walk(folder: string, under = ''): Promise<StoredFile[]> {
  const entries = await readdir(join(folder, under), { withFileTypes: true }).catch(() => []);
  const found = await Promise.all(
    entries.map(async (entry): Promise<StoredFile[]> => {
      const key = under ? `${under}/${entry.name}` : entry.name;
      if (entry.isDirectory()) return walk(folder, key);
      if (entry.name.includes('.part-')) return [];
      const info = await stat(join(folder, key)).catch(() => null);
      return info ? [{ key, size: info.size, modified: info.mtimeMs }] : [];
    }),
  );
  return found.flat();
}

export const listDisk = (disk: string, root = disksDir()) => walk(join(root, disk, 'files'));
