import { NodeError } from '@remppeg/node-sdk';
import { PROVIDERS, type KeyAccountDTO, type KeyDTO, type ProviderId } from '@remppeg/protocol';
import { and, asc, eq, isNotNull, isNull, lt, ne, notInArray, or, sql } from 'drizzle-orm';
import { db } from './db.ts';
import { env } from './env.ts';
import { checkKey, KeyError } from './providers.ts';
import { fetchVia, parseProxy, proxyAddress, proxyExit, type Fetch } from './proxy.ts';
import { apiKeys, keyAccounts, type ApiKeyRow, type KeyAccountRow } from './schema.ts';
import { ensureMasterKey, fingerprint, readMasterKey, seal, unseal } from './secret-box.ts';

/** Money comes back only when somebody tops up, so an empty key is tried once an hour. */
const EXHAUSTED_REST = 3600;
const RATE_LIMIT_REST = 60;

const toKeyDTO = (row: ApiKeyRow): KeyDTO => {
  const resting = row.state !== 'invalid' && row.restUntil !== null && row.restUntil > new Date();
  return {
    id: row.id,
    hint: row.hint,
    state: resting ? 'resting' : row.state,
    restUntil: resting ? row.restUntil!.toISOString() : null,
    error: resting || row.state !== 'ok' ? row.errorMessage : null,
    lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
  };
};

export async function listKeyAccounts(id?: string): Promise<KeyAccountDTO[]> {
  const accounts = await db.query.keyAccounts.findMany({
    ...(id ? { where: eq(keyAccounts.id, id) } : {}),
    with: { keys: { orderBy: asc(apiKeys.createdAt) } },
    orderBy: asc(keyAccounts.createdAt),
  });
  return accounts.map(({ id, provider, name, keys, proxyAddress, proxyExit, proxyError }) => ({
    id,
    provider,
    name,
    keys: keys.map(toKeyDTO),
    proxy: proxyAddress ? { address: proxyAddress, exit: proxyExit, error: proxyError } : null,
  }));
}

/** Columns for a proxy that has just been tried. Throws a `NodeError` when it does not work. */
export async function sealProxy(accountId: string, text: string) {
  const proxy = parseProxy(text);
  const exit = await proxyExit(proxy);
  return {
    proxySealed: seal(await ensureMasterKey(env.KEYSTORE_DIR), proxy.href, `proxy:${accountId}`),
    proxyAddress: proxyAddress(proxy),
    proxyExit: exit,
    proxyError: null,
  };
}
export const NO_PROXY = { proxySealed: null, proxyAddress: null, proxyExit: null, proxyError: null };

/** Fails when the proxy cannot be read: going around it would show the real address. */
async function openProxy(account: KeyAccountRow): Promise<URL | null> {
  if (!account.proxySealed) return null;
  try {
    return new URL(unseal(await readMasterKey(env.KEYSTORE_DIR), account.proxySealed, `proxy:${account.id}`));
  } catch {
    throw new NodeError('Не удалось расшифровать прокси: укажите его заново');
  }
}
/** Without a proxy. Tests send it to a stand-in, see `PROVIDERS_URL`. */
export const directFetch: Fetch = (url, init) => {
  const { host, pathname, search } = new URL(url);
  return fetch(env.PROVIDERS_URL ? `${env.PROVIDERS_URL}/${host}${pathname}${search}` : url, init);
};
export async function fetchFor(account: KeyAccountRow): Promise<Fetch> {
  const proxy = await openProxy(account);
  return proxy ? fetchVia(proxy) : directFetch;
}

/** How requests of this account go out, for those that need no key. */
export async function fetchOfAccount(accountId: string): Promise<Fetch> {
  const [account] = await db.select().from(keyAccounts).where(eq(keyAccounts.id, accountId));
  if (!account) throw new NodeError('Аккаунт с ключами удалён, выберите другой');
  return fetchFor(account);
}

/** A key is only ever sent to the service it belongs to, whatever a graph says. */
export async function requireProvider(accountId: string, provider: ProviderId): Promise<void> {
  const [account] = await db.select().from(keyAccounts).where(eq(keyAccounts.id, accountId));
  if (!account) throw new NodeError('Аккаунт с ключами удалён, выберите другой');
  if (account.provider !== provider) {
    throw new NodeError(`Аккаунт «${account.name}» от ${PROVIDERS[account.provider].label}, а нужен ${PROVIDERS[provider].label}: выберите другой`);
  }
}

/** Tries the proxy again and remembers how it went. */
export async function refreshProxy(account: KeyAccountRow): Promise<void> {
  const result = await openProxy(account)
    .then((proxy) => proxy && proxyExit(proxy))
    .then(
      (exit) => ({ proxyExit: exit, proxyError: null }),
      (error) => ({ proxyExit: null, proxyError: error instanceof NodeError ? error.message : 'Прокси не отвечает' }),
    );
  await db.update(keyAccounts).set(result).where(eq(keyAccounts.id, account.id));
}

/** Null when this key is already stored: in two budgets it would be spent twice as fast. */
export async function addKey(accountId: string, provider: ProviderId, secret: string): Promise<ApiKeyRow | null> {
  const master = await ensureMasterKey(env.KEYSTORE_DIR);
  const id = crypto.randomUUID();
  const [row] = await db
    .insert(apiKeys)
    .values({
      id,
      accountId,
      sealed: seal(master, secret, id),
      fingerprint: fingerprint(master, `${provider}:${secret}`),
      hint: secret.slice(-4),
    })
    .onConflictDoNothing({ target: apiKeys.fingerprint })
    .returning();
  return row ?? null;
}

const restSeconds = (error: KeyError) =>
  error.reason === 'exhausted' ? EXHAUSTED_REST : Math.min(error.retryAfter ?? RATE_LIMIT_REST, 3600);

async function markRefused(id: string, error: KeyError): Promise<void> {
  const rest = restSeconds(error);
  await db
    .update(apiKeys)
    .set({
      errorMessage: error.message,
      ...(error.reason === 'invalid' ? { state: 'invalid' } : { restUntil: new Date(Date.now() + rest * 1000) }),
    })
    .where(eq(apiKeys.id, id));
}

const markWorking = (id: string) =>
  db.update(apiKeys).set({ state: 'ok', restUntil: null, errorMessage: null }).where(eq(apiKeys.id, id));

async function open(row: ApiKeyRow): Promise<string> {
  try {
    return unseal(await readMasterKey(env.KEYSTORE_DIR), row.sealed, row.id);
  } catch {
    throw new KeyError('invalid', 'Не удалось расшифровать: добавьте ключ заново');
  }
}

/** Asks the provider and remembers the answer. */
export async function refreshKey(row: ApiKeyRow, account: KeyAccountRow): Promise<void> {
  try {
    if (await checkKey(account.provider, await open(row), await fetchFor(account))) await markWorking(row.id);
  } catch (error) {
    if (error instanceof KeyError) return markRefused(row.id, error);
    const errorMessage = `Не удалось проверить: ${error instanceof Error ? error.message : error}`;
    await db.update(apiKeys).set({ errorMessage }).where(eq(apiKeys.id, row.id));
  }
}

/** The key of the account that has been idle the longest. Locks the account, so workers take turns. */
const lease = (accountId: string, tried: string[]) =>
  db.transaction(async (tx) => {
    const [account] = await tx.select().from(keyAccounts).where(eq(keyAccounts.id, accountId)).for('update');
    if (!account) throw new NodeError('Аккаунт с ключами удалён, выберите другой');
    const [next] = await tx
      .select({ id: apiKeys.id })
      .from(apiKeys)
      .where(
        and(
          eq(apiKeys.accountId, accountId),
          ne(apiKeys.state, 'invalid'),
          or(isNull(apiKeys.restUntil), lt(apiKeys.restUntil, sql`now()`)),
          tried.length > 0 ? notInArray(apiKeys.id, tried) : undefined,
        ),
      )
      .orderBy(sql`${apiKeys.lastUsedAt} asc nulls first`, asc(apiKeys.createdAt))
      .limit(1);
    if (!next) return { account, key: null };
    const [key] = await tx
      .update(apiKeys)
      .set({ lastUsedAt: sql`clock_timestamp()` })
      .where(eq(apiKeys.id, next.id))
      .returning();
    return { account, key: key! };
  });

/** Every key of the account is refused or resting. */
export class NoKeyError extends NodeError {
  constructor(
    message: string,
    /** When the first of them is back, if any of them will be. */
    readonly retryAt: Date | null,
  ) {
    super(message);
  }
}

export interface KeyAccess {
  key: string;
  keyId: string;
  /** Goes through the proxy of the account. Nodes must not call the global fetch() with a key. */
  fetch: Fetch;
}

/** The very key a request was started with: nobody else can ask about it. */
export async function reopenKey(keyId: string): Promise<KeyAccess> {
  const [row] = await db
    .select()
    .from(apiKeys)
    .innerJoin(keyAccounts, eq(apiKeys.accountId, keyAccounts.id))
    .where(eq(apiKeys.id, keyId));
  if (!row) throw new NodeError('Ключ, с которым начат запрос, удалён: забрать результат нечем');
  return { key: await open(row.api_keys), keyId, fetch: await fetchFor(row.key_accounts) };
}

/**
 * Runs `call` with the next key of the account. When it throws a `KeyError` the key is put aside
 * and the call repeats with another one. Never leaves the account: accounts are separate budgets.
 */
export async function withKey<T>(accountId: string, call: (access: KeyAccess) => Promise<T>): Promise<T> {
  const tried: string[] = [];
  let last: KeyError | null = null;
  // Kept here too: a request that goes through at the same time clears the mark on the key.
  let limitedUntil: Date | null = null;
  for (;;) {
    const { account, key } = await lease(accountId, tried);
    if (!key) {
      const name = `${PROVIDERS[account.provider].label} · ${account.name}`;
      const [resting] = await db
        .select({ until: apiKeys.restUntil })
        .from(apiKeys)
        .where(and(eq(apiKeys.accountId, accountId), ne(apiKeys.state, 'invalid'), isNotNull(apiKeys.restUntil)))
        .orderBy(asc(apiKeys.restUntil))
        .limit(1);
      throw new NoKeyError(
        `В аккаунте «${name}» нет свободных ключей${last ? `: ${last.message.toLowerCase()}` : ''}`,
        [resting?.until, limitedUntil].filter((date) => date != null).sort((a, b) => a.getTime() - b.getTime())[0] ?? null,
      );
    }
    tried.push(key.id);
    try {
      const result = await call({ key: await open(key), keyId: key.id, fetch: await fetchFor(account) });
      if (key.state !== 'ok' || key.restUntil) await markWorking(key.id);
      return result;
    } catch (error) {
      if (!(error instanceof KeyError)) throw error;
      last = error;
      if (error.reason === 'rate-limit') limitedUntil ??= new Date(Date.now() + restSeconds(error) * 1000);
      await markRefused(key.id, error);
    }
  }
}
