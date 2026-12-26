import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';
import { link, mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const VERSION = 'v1';

/** AES-256-GCM. `context` is authenticated: a value moved to another row does not open. */
export function seal(master: Buffer, secret: string, context: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', master, iv).setAAD(Buffer.from(context));
  const data = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final(), cipher.getAuthTag()]);
  return [VERSION, iv.toString('base64url'), data.toString('base64url')].join('.');
}

export function unseal(master: Buffer, sealed: string, context: string): string {
  const [version, iv, data] = sealed.split('.');
  if (version !== VERSION || !iv || !data) throw new Error('Unknown secret format');
  const bytes = Buffer.from(data, 'base64url');
  const decipher = createDecipheriv('aes-256-gcm', master, Buffer.from(iv, 'base64url'))
    .setAAD(Buffer.from(context))
    .setAuthTag(bytes.subarray(-16));
  return Buffer.concat([decipher.update(bytes.subarray(0, -16)), decipher.final()]).toString('utf8');
}

/** Tells equal secrets apart from different ones without revealing either. */
export const fingerprint = (master: Buffer, secret: string) =>
  createHmac('sha256', master).update(`fingerprint:${secret}`).digest('hex');

/** The master key lives in a file outside the database, so a database dump alone opens nothing. */
export async function readMasterKey(dir: string): Promise<Buffer> {
  const key = Buffer.from(await readFile(join(dir, 'master.key'), 'utf8'), 'base64url');
  if (key.length !== 32) throw new Error(`${dir}/master.key is damaged`);
  return key;
}

/** Creates the master key on first use. Safe when several processes start at once. */
export async function ensureMasterKey(dir: string): Promise<Buffer> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const draft = join(dir, `.draft-${randomBytes(6).toString('hex')}`);
  await writeFile(draft, randomBytes(32).toString('base64url'), { mode: 0o600 });
  // link() refuses to replace an existing file, and the file appears with its content at once.
  await link(draft, join(dir, 'master.key')).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'EEXIST') throw error;
  }).finally(() => unlink(draft));
  return readMasterKey(dir);
}
