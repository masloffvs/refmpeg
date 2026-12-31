/**
 * Files of the editor: in MinIO on the system disk, or as plain files on a connected disk. A key
 * means the same file wherever it lies, so nothing that refers to files cares where they are.
 */
import { S3Client, type S3FilePresignOptions } from 'bun';
import { copyFile, mkdtemp, rm, stat, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { env } from './env.ts';
import {
  disksDir, filePath, findFile, listDisk, listDisks, primaryDisk, removeFromDisks, writeToDisk, type StoredFile,
} from './volumes.ts';

const client = new S3Client({
  endpoint: env.S3_ENDPOINT,
  bucket: env.S3_BUCKET,
  accessKeyId: env.S3_ACCESS_KEY,
  secretAccessKey: env.S3_SECRET_KEY,
  region: 'us-east-1',
});

/**
 * Signed links leave without a host, so they work at whatever address the editor is opened.
 * The gateway puts the host of S3_ENDPOINT back, because the signature covers it.
 */
function presign(key: string, options: S3FilePresignOptions): string {
  const { pathname, search } = new URL(client.presign(key, options));
  return pathname + search;
}

const URL_TTL = 12 * 60 * 60;
/** Handing out the same URL for a while lets the browser keep its video buffers and cache. */
const signed = new Map<string, { url: string; expires: number }>();

export const MIME: Record<string, string> = {
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime', '.mkv': 'video/x-matroska',
  '.flac': 'audio/flac', '.m4a': 'audio/mp4', '.mp3': 'audio/mpeg', '.wav': 'audio/wav',
  '.ogg': 'audio/ogg', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.gif': 'image/gif', '.zip': 'application/zip',
};
export const mimeOf = (key: string) => MIME[extname(key).toLowerCase()] ?? 'application/octet-stream';

/** A file and where it lies; `disk` is null for the system one. */
export type Located = StoredFile & { disk: string | null };

/** What MinIO holds. */
async function listSystem(prefix: string): Promise<Located[]> {
  const files: Located[] = [];
  let startAfter: string | undefined;
  for (;;) {
    const page = await client.list({ prefix, maxKeys: 1000, ...(startAfter ? { startAfter } : {}) });
    for (const object of page.contents ?? []) {
      files.push({ key: object.key, size: object.size ?? 0, modified: new Date(object.lastModified ?? 0).getTime(), disk: null });
    }
    if (!page.isTruncated || !page.contents?.length) return files;
    startAfter = page.contents.at(-1)!.key;
  }
}

/** Streams to disk, so file size is not limited by memory. */
async function fetchSystem(key: string, path: string): Promise<void> {
  const sink = Bun.file(path).writer();
  for await (const chunk of client.file(key).stream()) {
    sink.write(chunk);
    await sink.flush();
  }
  await sink.end();
}

async function save(key: string, body: Blob, type: string): Promise<void> {
  const disk = await primaryDisk();
  if (disk) await writeToDisk(disk, key, body);
  else await client.write(key, body, { type });
}

export const storage = {
  exists: async (key: string) => !!(await findFile(key)) || client.exists(key),

  async size(key: string): Promise<number> {
    const found = await findFile(key);
    return found ? (await stat(found.path)).size : (await client.stat(key)).size;
  },

  async download(key: string, path: string): Promise<void> {
    const found = await findFile(key);
    return found ? copyFile(found.path, path) : fetchSystem(key, path);
  },

  upload: (path: string, key: string, type: string) => save(key, Bun.file(path), type),

  put: (key: string, body: Blob) => save(key, body, body.type || 'application/octet-stream'),

  /** A file of its own with the same bytes, kept where new files are. */
  async copy(from: string, to: string): Promise<void> {
    const dir = await mkdtemp(join(tmpdir(), 'copy-'));
    try {
      const path = join(dir, 'file');
      await storage.download(from, path);
      await storage.upload(path, to, mimeOf(to));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },

  async removePrefix(prefix: string): Promise<void> {
    await removeFromDisks(prefix);
    for (;;) {
      const page = await client.list({ prefix, maxKeys: 500 });
      const keys = page.contents?.map((object) => object.key) ?? [];
      if (keys.length === 0) return;
      await Promise.all(keys.map((key) => client.delete(key)));
    }
  },

  /** Removes one file everywhere it lies. */
  async remove(key: string): Promise<void> {
    await Promise.all([removeFromDisks(key), client.delete(key)]);
  },

  /** Every stored file, on every connected disk. */
  async list(prefix = ''): Promise<Located[]> {
    const disks = (await listDisks()).filter((disk) => disk.connected);
    const lists = await Promise.all([
      listSystem(prefix),
      ...disks.map(async ({ name }) =>
        (await listDisk(name)).filter((file) => file.key.startsWith(prefix)).map((file) => ({ ...file, disk: name }))),
    ]);
    return lists.flat();
  },

  /** Moves a file between the system disk (null) and a connected one. The copy is checked before the original goes. */
  async move(file: Located, to: string | null): Promise<void> {
    const { key, disk: from } = file;
    if (from === to) return;
    const source = from === null ? null : Bun.file(filePath(disksDir(), from, key));
    let copied: number;
    if (to === null) {
      await client.write(key, source!, { type: mimeOf(key) });
      copied = (await client.stat(key)).size;
    } else {
      await writeToDisk(to, key, source ?? ((path) => fetchSystem(key, path)));
      const path = filePath(disksDir(), to, key);
      // The age of a file is what the cleanup goes by, so a move must not make it young again.
      await utimes(path, new Date(), new Date(file.modified));
      copied = (await stat(path)).size;
    }
    if (copied !== file.size) throw new Error(`Копия «${key}» не совпала с оригиналом по размеру`);
    if (from === null) await client.delete(key);
    else await rm(filePath(disksDir(), from, key), { force: true });
  },

  /** An upload lands in MinIO through its signed link: from there it goes to where new files are kept. */
  async settle(key: string): Promise<void> {
    const disk = await primaryDisk();
    if (!disk || (await findFile(key))) return;
    const file = (await listSystem(key)).find((found) => found.key === key);
    if (file) await storage.move(file, disk);
  },

  uploadUrl: (key: string) => presign(key, { method: 'PUT', expiresIn: URL_TTL }),

  url(key: string): string {
    const now = Date.now();
    const known = signed.get(key);
    if (known && known.expires - now > (URL_TTL * 1000) / 2) return known.url;
    if (signed.size > 5000) signed.clear();
    const url = presign(key, { expiresIn: URL_TTL });
    signed.set(key, { url, expires: now + URL_TTL * 1000 });
    return url;
  },

  downloadUrl: (key: string, filename: string) =>
    presign(key, {
      expiresIn: 5 * 60,
      contentDisposition: `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
    }),
};
