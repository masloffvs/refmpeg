import { connectDisk, DiskError, disconnectDisk, env, findFile, mimeOf, redis, setPrimary } from '@remppeg/infra';
import {
  cleanupSchema, cleanupSettingsSchema, deleteMediaSchema, diskTargetSchema, type CleanupResultDTO, type MediaItemDTO,
} from '@remppeg/protocol';
import { Hono, type Context } from 'hono';
import { HTTPException } from 'hono/http-exception';
import type { z } from 'zod';
import { selectForCleanup } from './library-rules.ts';
import { KNOWN_DISKS, LibraryError, libraryItems, removeItems, saveCleanupSettings, startMove, storageState, toMediaDTO } from './library.ts';

async function body<T>(c: Context, schema: z.ZodType<T>): Promise<T> {
  const parsed = schema.safeParse(await c.req.json().catch(() => undefined));
  if (parsed.success) return parsed.data;
  throw new HTTPException(400, { message: parsed.error.issues[0]?.message ?? 'Неверный запрос' });
}

/** What a disk or the library refuses is an answer for the person, not a failure of the server. */
const refusing = <T>(work: Promise<T>): Promise<T> =>
  work.catch((error) => {
    if (error instanceof DiskError || error instanceof LibraryError) throw new HTTPException(409, { message: error.message });
    throw error;
  });

export const library = new Hono();

library.get('/media', async (c) => {
  const items = await libraryItems();
  return c.json(items.sort((a, b) => b.modified - a.modified).map(toMediaDTO) satisfies MediaItemDTO[]);
});

library.post('/media/delete', async (c) => {
  const { ids } = await body(c, deleteMediaSchema);
  const wanted = new Set(ids);
  // Found anew by id: a request never names keys of the storage itself.
  return c.json((await removeItems((await libraryItems()).filter((item) => wanted.has(item.id)))) satisfies CleanupResultDTO);
});

library.post('/storage/cleanup', async (c) => {
  const { dryRun, ...rules } = await body(c, cleanupSchema);
  const chosen = selectForCleanup(await libraryItems(), rules, Date.now());
  const result = dryRun
    ? { count: chosen.length, bytes: chosen.reduce((sum, item) => sum + item.size, 0) }
    : await removeItems(chosen);
  return c.json(result satisfies CleanupResultDTO);
});

library.get('/storage', async (c) => c.json(await storageState()));

library.put('/storage/settings', async (c) => {
  await saveCleanupSettings(await body(c, cleanupSettingsSchema));
  return c.json(await storageState());
});

library.post('/storage/disks/:name/connect', async (c) => {
  await refusing(connectDisk(c.req.param('name')));
  await redis.sadd(KNOWN_DISKS, c.req.param('name'));
  return c.json(await storageState());
});

library.delete('/storage/disks/:name', async (c) => {
  const name = c.req.param('name');
  // A disk that is gone is merely forgotten.
  const gone = (await storageState()).missing.includes(name);
  if (!gone) await refusing(disconnectDisk(name));
  await redis.srem(KNOWN_DISKS, name);
  return c.json(await storageState());
});

library.post('/storage/primary', async (c) => {
  const { disk } = await body(c, diskTargetSchema);
  await refusing(setPrimary(disk));
  return c.json(await storageState());
});

library.post('/storage/move', async (c) => {
  const { disk } = await body(c, diskTargetSchema);
  await refusing(startMove(disk));
  return c.json(await storageState());
});

/**
 * The gateway asks here for a signed link that MinIO has no file for. MinIO checks the signature
 * before it looks for the file, so the request is a genuine one. The answer tells the gateway to
 * send the file from a disk itself.
 */
library.get('/storage/file', async (c) => {
  const url = new URL(c.req.header('x-file-uri') ?? '/', 'http://gateway');
  const prefix = `/${env.S3_BUCKET}/`;
  const key = url.pathname.startsWith(prefix) ? decodeURIComponent(url.pathname.slice(prefix.length)) : '';
  const found = key ? await findFile(key).catch(() => null) : null;
  if (!found) return c.json({ error: 'Файл не найден' }, 404);
  c.header('x-accel-redirect', `/_disks/${found.disk}/files/${key.split('/').map(encodeURIComponent).join('/')}`);
  c.header('content-type', mimeOf(key));
  const disposition = url.searchParams.get('response-content-disposition');
  if (disposition) c.header('content-disposition', disposition);
  return c.body(null, 200);
});
