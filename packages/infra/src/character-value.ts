/** What a character is on the way through a graph. Nothing here reads the database. */
import { CHARACTER_VIEWS, type AnyNodeDefinition, type CharacterArtifact } from '@remppeg/node-sdk';
import { canonicalJson, sha256 } from '@remppeg/node-sdk/hash';
import type { CharacterDTO } from '@remppeg/protocol';
import type { CharacterPhotoRow, CharacterRow } from './schema.ts';

/** The characters a node names in its params. */
export const characterIds = (definition: AnyNodeDefinition | undefined, params: Readonly<Record<string, unknown>>): string[] =>
  Object.entries(definition?.params ?? {}).flatMap(([name, param]) =>
    param.control.type === 'character' && typeof params[name] === 'string' ? [params[name]] : []);

export const characterPrefix = (characterId: string, photoId = '') => `characters/${characterId}/${photoId}`;

const order = Object.keys(CHARACTER_VIEWS);

/** By what they show, then by age: the order in which a model gets them. */
const sorted = (photos: readonly CharacterPhotoRow[]) =>
  [...photos].sort((a, b) => order.indexOf(a.view) - order.indexOf(b.view) || a.createdAt.getTime() - b.createdAt.getTime());

/** The value that travels along an edge: only the photos that are ready. */
export function toCharacterArtifact(row: CharacterRow, photos: readonly CharacterPhotoRow[]): CharacterArtifact {
  const ready = sorted(photos).flatMap(({ view, status, artifact }) =>
    status === 'ready' && artifact ? [{ view, artifact }] : []);
  const hash = sha256(canonicalJson({
    description: row.description,
    photos: ready.map(({ view, artifact }) => [view, artifact.hash]),
  }));
  return { kind: 'character', hash, characterId: row.id, name: row.name, description: row.description, photos: ready };
}

export const toCharacterDTO = (row: CharacterRow, photos: readonly CharacterPhotoRow[]): CharacterDTO => ({
  id: row.id,
  name: row.name,
  description: row.description,
  updatedAt: row.updatedAt.toISOString(),
  photos: sorted(photos).map((photo) => ({
    id: photo.id,
    view: photo.view,
    name: photo.name,
    status: photo.status,
    error: photo.errorMessage,
    artifact: photo.artifact,
  })),
});
