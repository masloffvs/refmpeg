/** The connection to DC0 and the queue of what has to be sent there. */
import { NodeError } from '@remppeg/node-sdk';
import type { Dc0Settings } from '@remppeg/protocol';
import { createPublisher, createReader, Dc0Error } from 'dc0-connect';
import { eq } from 'drizzle-orm';
import { db } from './db.ts';
import { finalOutputs, renderKey } from './dc0-results.ts';
import { env } from './env.ts';
import { dc0Files, dc0Outbox, dc0Settings, jobs, type Dc0SettingsRow } from './schema.ts';
import { ensureMasterKey, readMasterKey, seal, unseal } from './secret-box.ts';

const ID = 'dc0';
/** Who dc0 says sent the rows and read them. */
const ACTOR = 'remppeg';

export async function dc0Connection(): Promise<Dc0SettingsRow | null> {
  const [row] = await db.select().from(dc0Settings).where(eq(dc0Settings.id, ID));
  return row ?? null;
}

async function openKey(sealed: string, context: string): Promise<string> {
  try {
    return unseal(await readMasterKey(env.KEYSTORE_DIR), sealed, context);
  } catch {
    throw new NodeError('Не удалось расшифровать ключ DC0: введите его заново');
  }
}

export async function dc0Publisher(row: Dc0SettingsRow) {
  return createPublisher({ url: row.url, key: await openKey(row.projectKeySealed, 'dc0:project'), actor: ACTOR, retries: 2 });
}

/** Null without the key that reads. */
export async function dc0Reader(row: Dc0SettingsRow) {
  if (!row.materializerKeySealed) return null;
  return createReader({ url: row.url, key: await openKey(row.materializerKeySealed, 'dc0:materializer'), client: ACTOR });
}

/** The words for the user about what DC0 answered. */
export function dc0Message(error: unknown): string {
  if (!(error instanceof Dc0Error)) return error instanceof Error ? error.message : String(error);
  if (error.status === undefined) return `DC0 не отвечает: ${error.message.replace('No answer from dc0: ', '')}`;
  if (error.status === 401) return 'DC0 не принял ключ: проверьте его';
  if (error.status === 413) return 'DC0 не принял файл: он больше лимита на её стороне';
  if (error.status === 404) return `${error.message}. Импортируйте файл схемы в DC0`;
  const detail = (error.errors as { column?: string; message?: string }[] | undefined)?.[0];
  return `DC0 отказал: ${error.message}${detail?.message ? ` (${[detail.column, detail.message].filter(Boolean).join(' ')})` : ''}`;
}

/**
 * Asks DC0 whether the keys work and the tables are there, without writing anything. Throws a
 * `NodeError` with what is wrong.
 */
async function check(url: string, projectKey: string, materializerKey: string | null, tables: readonly string[]) {
  const address = url.replace(/\/+$/, '');
  // An empty list is refused with 400 after the key is accepted, and stores nothing.
  const response = await fetch(`${address}/api/ingest/${tables[0]}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${projectKey}`, 'x-actor': ACTOR, 'content-type': 'application/json' },
    body: '[]',
    signal: AbortSignal.timeout(15_000),
  }).catch(() => {
    throw new NodeError('DC0 не отвечает по этому адресу');
  });
  if (response.status === 401) throw new NodeError('DC0 не принял ключ проекта');
  if (response.status !== 400) throw new NodeError(`По этому адресу не DC0 или он не готов: ответ ${response.status}`);
  if (materializerKey === null) return;
  const reader = createReader({ url: address, key: materializerKey, retries: 1, timeoutMs: 15_000 });
  const open = await reader.tables().catch((error) => {
    if (error instanceof Dc0Error && error.status === 401) throw new NodeError('DC0 не принял ключ материализатора');
    throw new NodeError(dc0Message(error));
  });
  const missing = tables.filter((table) => !open.some((known) => known.name === table));
  if (missing.length > 0) {
    throw new NodeError(`Материализатору не открыты таблицы ${missing.join(', ')}: импортируйте файл схемы в DC0`);
  }
}

/**
 * Stores the connection once DC0 has answered with these keys. A stored key is never sent to another
 * address: whoever changes the address has to type the keys again.
 */
export async function saveDc0Connection(settings: Dc0Settings, tables: readonly string[]): Promise<void> {
  const before = await dc0Connection();
  const url = settings.url.replace(/\/+$/, '');
  const moved = !before || before.url !== url;
  if (moved && !settings.projectKey) throw new NodeError('Введите ключ проекта DC0');

  const projectKey = settings.projectKey ?? await openKey(before!.projectKeySealed, 'dc0:project');
  const keptReader = settings.materializerKey === undefined && !moved ? before.materializerKeySealed : null;
  const materializerKey = settings.materializerKey ?? (keptReader ? await openKey(keptReader, 'dc0:materializer') : null);
  await check(url, projectKey, materializerKey, tables);

  const master = await ensureMasterKey(env.KEYSTORE_DIR);
  const values = {
    url,
    projectKeySealed: seal(master, projectKey, 'dc0:project'),
    projectKeyHint: projectKey.slice(-4),
    materializerKeySealed: materializerKey === null ? null : seal(master, materializerKey, 'dc0:materializer'),
    materializerKeyHint: materializerKey?.slice(-4) ?? null,
    renders: settings.renders,
    backups: settings.backups,
    errorMessage: null,
  };
  // Another key is another project of DC0, which has nothing of what was sent before.
  const elsewhere = !!before && (moved || (await openKey(before.projectKeySealed, 'dc0:project').catch(() => null)) !== projectKey);
  await db.transaction(async (tx) => {
    await tx.insert(dc0Settings).values({ id: ID, ...values }).onConflictDoUpdate({ target: dc0Settings.id, set: values });
    if (elsewhere) {
      await tx.delete(dc0Outbox);
      await tx.delete(dc0Files);
    }
    if (!settings.renders) await tx.delete(dc0Outbox).where(eq(dc0Outbox.kind, 'render'));
  });
}

/** Forgets the keys and everything that waited. What DC0 has stays there. */
export async function removeDc0Connection(): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.delete(dc0Settings);
    await tx.delete(dc0Outbox);
    await tx.delete(dc0Files);
  });
}

/** Called when a run ends. Does nothing unless sending renders is switched on. */
export async function queueRenders(runId: string): Promise<void> {
  if (!(await dc0Connection())?.renders) return;
  const results = finalOutputs(await db.select().from(jobs).where(eq(jobs.runId, runId)));
  if (results.length === 0) return;
  await db
    .insert(dc0Outbox)
    .values(results.map(({ row, output, artifact }) => ({
      key: renderKey(row.projectId, row.nodeId, output, artifact),
      kind: 'render' as const,
      projectId: row.projectId,
      render: {
        nodeId: row.nodeId,
        nodeType: row.nodeType,
        output,
        artifact,
        renderedAt: (row.finishedAt ?? new Date()).toISOString(),
      },
    })))
    .onConflictDoNothing();
}
