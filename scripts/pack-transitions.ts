/**
 * Seals the transition clips into `packages/nodes/transitions.pack` with the password the sounds
 * were sealed with, so that entering it once opens both libraries.
 *
 *   bun run pack-transitions [folder with the mp4 files]
 */
import { join, resolve } from 'node:path';
import { deriveKey, openEntry, readPack, writePack } from '../packages/infra/src/sound-pack.ts';
import { CLIPS } from '../packages/nodes/src/transitions/library.ts';
import { ask } from './ask-password.ts';

const root = resolve(import.meta.dir, '..');
const folder = resolve(process.argv[2] ?? join(root, 'packages/nodes/transitions'));
const file = (id: string) => Bun.file(join(folder, `${id}.mp4`));

const missing: string[] = [];
for (const { id } of CLIPS) if (!(await file(id).exists())) missing.push(`${id}.mp4`);
if (missing.length > 0) {
  console.error(`Не хватает файлов в ${folder}: ${missing.join(', ')}`);
  process.exit(1);
}

const sounds = readPack(Buffer.from(await Bun.file(join(root, 'packages/nodes/sfx.pack')).arrayBuffer()));
const password = await ask('Пароль библиотеки звуков: ');
if (!openEntry(sounds.bodies, sounds.header.check, await deriveKey(password, sounds.header.salt))) {
  console.error('Пароль не подходит к sfx.pack');
  process.exit(1);
}

const clips = new Map<string, Buffer>();
for (const { id } of CLIPS) clips.set(id, Buffer.from(await file(id).arrayBuffer()));
const out = join(root, 'packages/nodes/transitions.pack');
await Bun.write(out, await writePack(clips, password, sounds.header.salt));
console.log(`Готово: ${out}, переходов: ${clips.size}.`);
