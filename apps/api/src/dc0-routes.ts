/** The optional link to DC0: its keys, what has been sent and bringing backups back. */
import {
  db, dc0Connection, dc0Message, dc0Outbox, projects, removeDc0Connection, saveDc0Connection,
} from '@remppeg/infra';
import { NodeError } from '@remppeg/node-sdk';
import { DC0_TABLES, dc0RestoreSchema, dc0SettingsSchema, type Dc0DTO } from '@remppeg/protocol';
import { Dc0Error } from 'dc0-connect';
import { count, eq, isNotNull, and } from 'drizzle-orm';
import { Hono, type Context } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';
import { listBackups, restoreState, startRestore } from './dc0-restore.ts';
import { retryDc0, sendToDc0 } from './dc0-send.ts';

async function body<T>(c: Context, schema: z.ZodType<T>): Promise<T> {
  const parsed = schema.safeParse(await c.req.json().catch(() => undefined));
  if (parsed.success) return parsed.data;
  throw new HTTPException(400, { message: parsed.error.issues[0]?.message ?? 'Неверный запрос' });
}

/** What DC0 or a wrong key says is an answer for the user, not a failure of this server. */
const fromDc0 = <T>(request: Promise<T>): Promise<T> =>
  request.catch((error) => {
    if (error instanceof NodeError || error instanceof Dc0Error) throw new HTTPException(422, { message: dc0Message(error) });
    throw error;
  });

async function status(): Promise<Dc0DTO> {
  const connection = await dc0Connection();
  const rows = await db.select({ kind: dc0Outbox.kind, state: dc0Outbox.state, count: count() }).from(dc0Outbox).groupBy(dc0Outbox.kind, dc0Outbox.state);
  const total = (state: string, kind?: string) =>
    rows.filter((row) => row.state === state && (!kind || row.kind === kind)).reduce((sum, row) => sum + row.count, 0);
  const [saved] = await db.select({ count: count() }).from(dc0Outbox).where(and(eq(dc0Outbox.kind, 'project'), isNotNull(dc0Outbox.sentHash)));
  const [all] = await db.select({ count: count() }).from(projects);
  const [refused] = await db.select({ error: dc0Outbox.errorMessage }).from(dc0Outbox).where(isNotNull(dc0Outbox.errorMessage)).limit(1);
  const savedProjects = saved!.count;
  // Projects that have never been saved wait too, though nothing of them is queued yet.
  const unsaved = connection?.backups ? Math.max(0, all!.count - savedProjects - total('pending', 'project') - total('failed', 'project')) : 0;
  return {
    connection: connection && {
      url: connection.url,
      projectKey: connection.projectKeyHint,
      materializerKey: connection.materializerKeyHint,
      renders: connection.renders,
      backups: connection.backups,
    },
    pending: total('pending') + unsaved,
    failed: total('failed'),
    sentRenders: total('sent', 'render'),
    savedProjects,
    lastSentAt: connection?.lastSentAt?.toISOString() ?? null,
    error: connection?.errorMessage ?? refused?.error ?? null,
    restore: restoreState(),
  };
}

export const dc0Routes = new Hono();

dc0Routes.get('/dc0', async (c) => c.json(await status()));

dc0Routes.put('/dc0', async (c) => {
  const settings = await body(c, dc0SettingsSchema);
  await fromDc0(saveDc0Connection(settings, Object.values(DC0_TABLES)));
  sendToDc0();
  return c.json(await status());
});

dc0Routes.delete('/dc0', async (c) => {
  await removeDc0Connection();
  return c.json(await status());
});

dc0Routes.post('/dc0/send', async (c) => {
  await retryDc0();
  return c.json(await status(), 202);
});

dc0Routes.get('/dc0/backups', async (c) => c.json(await fromDc0(listBackups())));

dc0Routes.post('/dc0/restore', async (c) => {
  const { versions } = await body(c, dc0RestoreSchema);
  await fromDc0(startRestore(versions));
  return c.json(await status(), 202);
});
