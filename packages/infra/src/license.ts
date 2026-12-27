/**
 * Opening the libraries of sounds and transitions. The password is never kept: only the key made of it, in the keystore
 * volume, which the api writes and the workers read.
 */
import { NodeError } from '@remppeg/node-sdk';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { env } from './env.ts';
import { deriveKey, openEntry, readPack } from './sound-pack.ts';

const keyFile = () => join(env.KEYSTORE_DIR, 'sfx.key');
const LIBRARIES = { sounds: 'sfx.pack', transitions: 'transitions.pack' } as const;
type Library = keyof typeof LIBRARIES;

/** The pack that comes with the build, or one put into the keystore volume to take its place. */
async function currentPack(library: Library) {
  const name = LIBRARIES[library];
  for (const path of [join(env.KEYSTORE_DIR, name), resolve(import.meta.dir, '../../nodes', name)]) {
    const bytes = await readFile(path).catch(() => null);
    if (bytes) return readPack(bytes);
  }
  return null;
}
type Pack = NonNullable<Awaited<ReturnType<typeof currentPack>>>;

/** The stored key, if it opens this pack. */
async function storedKey(pack: Pack) {
  const text = await readFile(keyFile(), 'utf8').catch(() => null);
  if (!text) return null;
  const key = Buffer.from(text, 'base64url');
  return key.length === 32 && openEntry(pack.bodies, pack.header.check, key) ? key : null;
}

export async function licenseStatus() {
  const [sounds, transitions] = await Promise.all([currentPack('sounds'), currentPack('transitions')]);
  const packs = [sounds, transitions].filter((pack) => !!pack);
  const open = await Promise.all(packs.map(storedKey));
  return {
    present: packs.length > 0,
    activated: packs.length > 0 && open.every(Boolean),
    sounds: sounds?.header.files.length ?? 0,
    transitions: transitions?.header.files.length ?? 0,
  };
}

let queue: Promise<unknown> = Promise.resolve();

/** False for a wrong password. Attempts go one by one, so that guessing stays slow and small. */
export function activateLicense(password: string): Promise<boolean> {
  const attempt = queue.then(async () => {
    // The packs are sealed with one salt, so the key of the first opens the others too.
    const pack = (await currentPack('sounds')) ?? (await currentPack('transitions'));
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

/** Writes a file of a library to `path`, for the job that uses it. */
async function openFile(library: Library, id: string, path: string): Promise<void> {
  const pack = await currentPack(library);
  if (!pack) throw new NodeError('В этой сборке нет такой библиотеки');
  const key = await storedKey(pack);
  if (!key) throw new NodeError('Библиотека не активирована: введите пароль на странице «Лицензия»');
  const entry = pack.header.files.find((file) => file.id === id);
  const data = entry && openEntry(pack.bodies, entry, key);
  if (!data) throw new NodeError('Этого файла нет в архиве библиотеки');
  await writeFile(path, data, { mode: 0o600 });
}

export const openLibrarySound = (id: string, path: string) => openFile('sounds', id, path);
export const openLibraryClip = (id: string, path: string) => openFile('transitions', id, path);
