import { describe, expect, test } from 'bun:test';
import { resolve } from 'node:path';
import { deriveKey, openEntry, readPack, writePack } from '../../infra/src/sound-pack.ts';
import { bounceChains, DIRECTIONS, type Direction } from '../src/transitions/bounce.ts';
import { CLIPS } from '../src/transitions/index.ts';

describe('transition library', () => {
  test('every clip has a name of its own, and its cut inside it', () => {
    expect(new Set(CLIPS.map((clip) => clip.id)).size).toBe(CLIPS.length);
    for (const clip of CLIPS) {
      expect(clip.hit).toBeGreaterThan(0);
      expect(clip.hit).toBeLessThan(clip.duration);
    }
  });

  test('one password entry opens packs sealed with one salt', async () => {
    const sounds = readPack(await writePack(new Map([['s', Buffer.from('sound')]]), 'a long enough phrase'));
    const clips = readPack(await writePack(new Map([['c', Buffer.from('clip')]]), 'a long enough phrase', sounds.header.salt));
    const key = await deriveKey('a long enough phrase', sounds.header.salt);
    expect(openEntry(clips.bodies, clips.header.check, key)).not.toBeNull();
    expect(openEntry(clips.bodies, clips.header.files[0]!, key)?.toString()).toBe('clip');
  });

  test('the pack of the repository, when there is one, has every clip', async () => {
    const file = Bun.file(resolve(import.meta.dir, '../transitions.pack'));
    if (!(await file.exists())) return;
    const { header } = readPack(Buffer.from(await file.arrayBuffer()));
    expect(header.files.map((entry) => entry.id)).toEqual(CLIPS.map((clip) => clip.id));
    // Sealed with the salt of the sounds, or one entry of the password would not open both.
    const sounds = readPack(Buffer.from(await Bun.file(resolve(import.meta.dir, '../sfx.pack')).arrayBuffer()));
    expect(header.salt).toBe(sounds.header.salt);
  });
});

describe('rgb bounce', () => {
  test('tiles only along the way it flies, and works only on its frames', () => {
    for (const direction of Object.keys(DIRECTIONS) as Direction[]) {
      const graph = bounceChains({ direction, width: 320, height: 240, from: 48, frames: 24, strength: 1 }).join(';');
      expect(graph).toContain('trim=end_frame=48,');
      expect(graph).toContain('trim=start_frame=48:end_frame=72,');
      expect(graph).toContain('trim=start_frame=72,');
      expect(graph.includes('hstack')).toBe(DIRECTIONS[direction].x !== 0);
      expect(graph.includes('vstack')).toBe(DIRECTIONS[direction].y !== 0);
    }
  });
});
