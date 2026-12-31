/** The character editor: who they are, what they look like, and the photos that show it. */
import {
  characterPhotos, characterPrefix, characters, db, loadCharacterRows, queue, storage, toCharacterDTO,
} from '@remppeg/infra';
import {
  completePhotoSchema, createCharacterSchema, createPhotoSchema, MAX_CHARACTER_PHOTOS, updateCharacterSchema,
  updatePhotoSchema, type CharacterDTO,
} from '@remppeg/protocol';
import type { CharacterView, MediaArtifact } from '@remppeg/node-sdk';
import { and, eq, sql } from 'drizzle-orm';
import { Hono, type Context } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';
import { Refusal } from './store.ts';
import { signCharacter } from './urls.ts';

async function body<T>(c: Context, schema: z.ZodType<T>): Promise<T> {
  const parsed = schema.safeParse(await c.req.json().catch(() => undefined));
  if (parsed.success) return parsed.data;
  throw new HTTPException(400, { message: parsed.error.issues[0]?.message ?? 'Неверный запрос' });
}

const notFound = (what: string) => new Refusal(`${what} не найден`, 404);

function uuidParam(c: Context, what: string): string {
  const id = c.req.param('id');
  if (!z.uuid().safeParse(id).success) throw notFound(what);
  return id!;
}

export async function listCharacters(): Promise<CharacterDTO[]> {
  return (await loadCharacterRows()).map(({ row, photos }) => signCharacter(toCharacterDTO(row, photos)));
}

export async function getCharacter(id: string): Promise<CharacterDTO> {
  const [found] = await loadCharacterRows([id]);
  if (!found) throw notFound('Персонаж');
  return signCharacter(toCharacterDTO(found.row, found.photos));
}

async function getPhoto(c: Context) {
  const [row] = await db.select().from(characterPhotos).where(eq(characterPhotos.id, uuidParam(c, 'Фото')));
  if (!row) throw notFound('Фото');
  return row;
}

/** A change of a photo is a change of its character: the list shows what was edited last. */
const touch = (characterId: string) =>
  db.update(characters).set({ updatedAt: new Date() }).where(eq(characters.id, characterId));

export async function createCharacter(values: { name: string; description?: string | undefined }): Promise<CharacterDTO> {
  const [row] = await db.insert(characters).values(values).returning();
  return toCharacterDTO(row!, []);
}

export async function updateCharacter(id: string, changes: { name?: string | undefined; description?: string | undefined }): Promise<CharacterDTO> {
  const [row] = await db.update(characters).set({ ...changes, updatedAt: new Date() }).where(eq(characters.id, id)).returning();
  if (!row) throw notFound('Персонаж');
  return getCharacter(id);
}

async function makeRoom(characterId: string, more: number): Promise<void> {
  const [counted] = await db
    .select({ count: sql<number>`count(*)`.mapWith(Number) })
    .from(characterPhotos)
    .where(eq(characterPhotos.characterId, characterId));
  if (counted!.count + more > MAX_CHARACTER_PHOTOS) {
    throw new Refusal(`Больше ${MAX_CHARACTER_PHOTOS} фото у персонажа не бывает: удалите лишние`, 409);
  }
}

/**
 * Makes photos out of pictures the editor holds already, such as results of nodes. Each is copied,
 * so that it stays when its source goes, and is prepared like an uploaded one.
 */
export async function addPhotos(
  characterId: string,
  pictures: readonly { view: CharacterView; name: string; artifact: MediaArtifact }[],
): Promise<string[]> {
  await getCharacter(characterId);
  await makeRoom(characterId, pictures.length);
  const added: string[] = [];
  for (const { view, name, artifact } of pictures) {
    const id = crypto.randomUUID();
    const s3Key = `${characterPrefix(characterId, id)}/source${artifact.s3Key.slice(artifact.s3Key.lastIndexOf('.'))}`;
    await storage.copy(artifact.s3Key, s3Key);
    await db.insert(characterPhotos).values({ id, characterId, name, view, s3Key, size: artifact.info.size, status: 'processing' });
    await queue.add('character.ingest', { photoId: id }, { jobId: `photo-${id}` });
    added.push(id);
  }
  await touch(characterId);
  return added;
}

export async function removePhoto(characterId: string, photoId: string): Promise<void> {
  const gone = await db
    .delete(characterPhotos)
    .where(and(eq(characterPhotos.id, photoId), eq(characterPhotos.characterId, characterId)))
    .returning();
  if (gone.length === 0) throw notFound('Фото');
  await storage.removePrefix(`${characterPrefix(characterId, photoId)}/`);
  await touch(characterId);
}

export const characterRoutes = new Hono();

characterRoutes.get('/characters', async (c) => c.json(await listCharacters()));

characterRoutes.post('/characters', async (c) => c.json(await createCharacter(await body(c, createCharacterSchema)), 201));

characterRoutes.get('/characters/:id', async (c) => c.json(await getCharacter(uuidParam(c, 'Персонаж'))));

characterRoutes.patch('/characters/:id', async (c) => {
  const id = uuidParam(c, 'Персонаж');
  return c.json(await updateCharacter(id, await body(c, updateCharacterSchema)));
});

characterRoutes.delete('/characters/:id', async (c) => {
  const id = uuidParam(c, 'Персонаж');
  const [row] = await db.delete(characters).where(eq(characters.id, id)).returning();
  if (!row) throw notFound('Персонаж');
  await storage.removePrefix(characterPrefix(id));
  return c.body(null, 204);
});

/** Step 1: reserve a row and hand out a URL, so that bytes go from the browser to MinIO. */
characterRoutes.post('/characters/:id/photos', async (c) => {
  const { id: characterId } = await getCharacter(uuidParam(c, 'Персонаж'));
  const { name, size, view } = await body(c, createPhotoSchema);
  await makeRoom(characterId, 1);
  const id = crypto.randomUUID();
  const extension = /\.([a-z0-9]{1,8})$/i.exec(name)?.[1]?.toLowerCase() ?? 'bin';
  const s3Key = `${characterPrefix(characterId, id)}/source.${extension}`;
  await db.insert(characterPhotos).values({ id, characterId, name, size, view, s3Key });
  await touch(characterId);
  return c.json({ id, uploadUrl: storage.uploadUrl(s3Key) }, 201);
});

/** Step 2: the upload is done, let a worker prepare the picture. */
characterRoutes.post('/character-photos/:id/complete', async (c) => {
  const photo = await getPhoto(c);
  await body(c, completePhotoSchema);
  if (!(await storage.exists(photo.s3Key))) throw new HTTPException(409, { message: 'Фото ещё не загружено в хранилище' });
  // A presigned PUT cannot limit the size, so the real one is checked here.
  const size = await storage.size(photo.s3Key);
  const [row] = await db
    .update(characterPhotos)
    .set({ status: 'processing', size })
    .where(and(eq(characterPhotos.id, photo.id), eq(characterPhotos.status, 'uploading')))
    .returning();
  if (row) await queue.add('character.ingest', { photoId: row.id }, { jobId: `photo-${row.id}` });
  return c.json(await getCharacter(photo.characterId));
});

characterRoutes.patch('/character-photos/:id', async (c) => {
  const photo = await getPhoto(c);
  await db.update(characterPhotos).set(await body(c, updatePhotoSchema)).where(eq(characterPhotos.id, photo.id));
  await touch(photo.characterId);
  return c.json(await getCharacter(photo.characterId));
});

characterRoutes.delete('/character-photos/:id', async (c) => {
  const photo = await getPhoto(c);
  await removePhoto(photo.characterId, photo.id);
  return c.json(await getCharacter(photo.characterId));
});
