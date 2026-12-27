/**
 * Seals the sounds of the library into `packages/nodes/sfx.pack` with a password of your choice.
 *
 *   bun run pack-sounds [folder with the mp3 files]
 */
import { readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { MIN_PASSWORD, writePack } from '../packages/infra/src/sound-pack.ts';
import { SOUNDS } from '../packages/nodes/src/sfx/library.ts';

const root = resolve(import.meta.dir, '..');
const folder = resolve(process.argv[2] ?? join(root, 'packages/nodes/sfx'));
const slug = (name: string) => name.toLowerCase().replace(/\.mp3$/, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

const files = new Map((await readdir(folder)).filter((name) => name.toLowerCase().endsWith('.mp3')).map((name) => [slug(name), name]));
const missing = SOUNDS.filter((sound) => !files.has(sound.id)).map((sound) => sound.label);
if (missing.length > 0) {
  console.error(`Не хватает файлов в ${folder}: ${missing.join(', ')}`);
  process.exit(1);
}

/** Reads a line without showing it. */
function ask(question: string): Promise<string> {
  const { stdin, stdout } = process;
  if (!stdin.isTTY) {
    console.error('Запустите в обычном терминале: пароль вводится с клавиатуры');
    process.exit(1);
  }
  stdout.write(question);
  stdin.setRawMode(true);
  stdin.resume();
  return new Promise((done) => {
    let typed = '';
    const onData = (chunk: Buffer) => {
      for (const char of chunk.toString('utf8')) {
        if (char === '\u0003') process.exit(130);
        if (char === '\r' || char === '\n') {
          stdin.off('data', onData);
          stdin.setRawMode(false);
          stdin.pause();
          stdout.write('\n');
          return done(typed);
        }
        if (char === '\u007f' || char === '\b') typed = typed.slice(0, -1);
        else if (char >= ' ') typed += char;
      }
    };
    stdin.on('data', onData);
  });
}

console.log('Архив будет лежать в публичном репозитории, и подбирать пароль к нему можно сколько угодно.');
const password = await ask(`Придумайте пароль (не короче ${MIN_PASSWORD} символов): `);
if (password.length < MIN_PASSWORD) {
  console.error('Слишком короткий: возьмите фразу из нескольких слов');
  process.exit(1);
}
if ((await ask('Ещё раз: ')) !== password) {
  console.error('Пароли не совпали');
  process.exit(1);
}

const sounds = new Map<string, Buffer>();
for (const { id } of SOUNDS) sounds.set(id, Buffer.from(await Bun.file(join(folder, files.get(id)!)).arrayBuffer()));
const out = join(root, 'packages/nodes/sfx.pack');
await Bun.write(out, await writePack(sounds, password));
console.log(`Готово: ${out}, звуков: ${sounds.size}. Пароль запомните: восстановить его нельзя.`);
