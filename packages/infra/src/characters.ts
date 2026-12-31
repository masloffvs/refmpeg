/** Characters as the database holds them. */
import type { CharacterArtifact } from '@remppeg/node-sdk';
import { asc, inArray } from 'drizzle-orm';
import { toCharacterArtifact } from './character-value.ts';
import { db } from './db.ts';
import { characterPhotos, characters } from './schema.ts';

export * from './character-value.ts';

/** The characters among these ids, each with its photos. */
export async function loadCharacterRows(ids?: readonly string[]) {
  if (ids && ids.length === 0) return [];
  const rows = await db
    .select()
    .from(characters)
    .where(ids ? inArray(characters.id, [...ids]) : undefined)
    .orderBy(asc(characters.createdAt));
  if (rows.length === 0) return [];
  const photos = await db
    .select()
    .from(characterPhotos)
    .where(inArray(characterPhotos.characterId, rows.map((row) => row.id)));
  return rows.map((row) => ({ row, photos: photos.filter((photo) => photo.characterId === row.id) }));
}

export async function loadCharacters(ids: readonly string[]): Promise<Map<string, CharacterArtifact>> {
  const found = await loadCharacterRows(ids);
  return new Map(found.map(({ row, photos }) => [row.id, toCharacterArtifact(row, photos)]));
}
