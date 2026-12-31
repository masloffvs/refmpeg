import { describe, expect, test } from 'bun:test';
import type { CharacterArtifact, MediaArtifact } from '@remppeg/node-sdk';
import { registry } from '@remppeg/nodes';
import { characterIds, toCharacterArtifact } from '../src/character-value.ts';
import { createInvocation, executeInline } from '../src/invocation.ts';
import type { CharacterPhotoRow, CharacterRow } from '../src/schema.ts';

const ID = '11111111-1111-4111-8111-111111111111';
const picture = (hash: string): MediaArtifact => ({
  kind: 'image', hash, s3Key: hash, mimeType: 'image/jpeg', thumbKey: null, previewKey: null,
  info: {
    duration: null, width: 2, height: 2, fps: null, hasVideo: true, hasAudio: false, videoCodec: null,
    audioCodec: null, pixelFormat: null, sampleRate: null, bitrate: null, format: '', size: 1,
  },
});
const row: CharacterRow = { id: ID, name: 'Анна', description: 'рыжая', createdAt: new Date(0), updatedAt: new Date(0) };
const photo = (id: string, view: CharacterPhotoRow['view'], status: CharacterPhotoRow['status'] = 'ready'): CharacterPhotoRow => ({
  id, characterId: ID, view, name: `${id}.jpg`, status, s3Key: id, size: 1,
  artifact: status === 'ready' ? picture(id) : null, errorMessage: null, createdAt: new Date(0),
});

const actor = registry.get('character.actor')!;
const invoke = (character: CharacterArtifact | undefined) =>
  createInvocation(actor, { character: ID }, {}, () => undefined, { findCharacter: () => character });

describe('a character on the way through a graph', () => {
  const made = toCharacterArtifact(row, [photo('b', 'full'), photo('a', 'face'), photo('c', 'back', 'processing')]);

  test('only ready photos travel, the face first', () => {
    expect(made.photos.map((one) => one.view)).toEqual(['face', 'full']);
  });

  test('looks and photos are what is drawn anew, a new name is not', () => {
    const photos = [photo('a', 'face'), photo('b', 'full')];
    const hash = invoke(made).inputHash;
    expect(invoke(toCharacterArtifact({ ...row, name: 'Аня' }, photos)).inputHash).toBe(hash);
    expect(invoke(toCharacterArtifact({ ...row, description: 'брюнетка' }, photos)).inputHash).not.toBe(hash);
    expect(invoke(toCharacterArtifact(row, [photos[0]!])).inputHash).not.toBe(hash);
  });

  test('a node says which character it needs and why it cannot have it', () => {
    expect(characterIds(actor, { character: ID })).toEqual([ID]);
    expect(characterIds(actor, { character: null })).toEqual([]);
    expect(() => invoke(undefined)).toThrow('удалён');
    expect(() => invoke(toCharacterArtifact(row, []))).toThrow('нет ни одной готовой фотографии');
  });

  test('the node "Персонаж" hands on what it got', async () => {
    expect((await executeInline(invoke(made))).character).toEqual(made);
  });
});
