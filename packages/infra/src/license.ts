/**
 * Opening the sound library. The password is never kept: only the key made of it, in the keystore
 * volume, which the api writes and the workers read.
 */
import { NodeError } from '@remppeg/node-sdk';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { env } from './env.ts';
import { deriveKey, openEntry, readPack } from './sound-pack.ts';

/** The pack that comes with the build, and one put into the keystore volume to take its place. */
const BUILT_IN = resolve(import.meta.dir, '../../nodes/sfx.pack');
const keyFile = () => join(env.KEYSTORE_DIR, 'sfx.key');

async function currentPack() {
  for (const path of [join(env.KEYSTORE_DIR, 'sfx.pack'), BUILT_IN]) {
    const bytes = await readFile(path).catch(() => null);
    if (bytes) return readPack(bytes);
  }
  return null;
}

/** The stored key, if it opens the pack there is now. */
async function storedKey(pack: NonNullable<Awaited<ReturnType<typeof currentPack>>>) {
  const text = await readFile(keyFile(), 'utf8').catch(() => null);
  if (!text) return null;
  const key = Buffer.from(text, 'base64url');
  return key.length === 32 && openEntry(pack.bodies, pack.header.check, key) ? key : null;
}

export async function licenseStatus() {
  const pack = await currentPack();
  return {
    present: !!pack,
    activated: !!pack && !!(await storedKey(pack)),
    sounds: pack?.header.files.length ?? 0,
  };
}

let queue: Promise<unknown> = Promise.resolve();

/** False for a wrong password. Attempts go one by one, so that guessing stays slow and small. */
export function activateLicense(password: string): Promise<boolean> {
  const attempt = queue.then(async () => {
    const pack = await currentPack();
    if (!pack) return false;
    const key = await deriveKey(password, pack.header.salt);
    if (!openEntry(pack.bodies, pack.header.check, key)) {
      await Bun.sleep(1000);
      return false;
    }
    await mkdir(env.KEYSTORE_DIR, { recursive: true, mode: 0o700 });
    await writeFile(keyFile(), key.toString('base64url'), { mode: 0o600 });
    return true;
  });
  queue = attempt.catch(() => {});
  return attempt;
}

export const deactivateLicense = () => rm(keyFile(), { force: true });

/** Writes a sound of the library to `path`, for the job that uses it. */
export async function openLibrarySound(id: string, path: string): Promise<void> {
  const pack = await currentPack();
  const key = pack && (await storedKey(pack));
  if (!pack || !key) throw new NodeError('Библиотека звуков не активирована: введите пароль на странице «Лицензия»');
  const entry = pack.header.files.find((file) => file.id === id);
  const sound = entry && openEntry(pack.bodies, entry, key);
  if (!sound) throw new NodeError('Этого звука нет в архиве библиотеки');
  await writeFile(path, sound, { mode: 0o600 });
}
