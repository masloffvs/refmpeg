import { describe, expect, test } from 'bun:test';
import { resolve } from 'node:path';
import { sourcePorts } from '@remppeg/node-sdk';
import { deriveKey, openEntry, readPack, writePack } from '../../infra/src/sound-pack.ts';
import { dryVoiceGraph } from '../src/audio/dry-voice.ts';
import { hearing, positionGraph } from '../src/audio/position.ts';
import { StereoPositionNode } from '../src/audio/spatial.ts';
import { CrossfadeNode, hitChain } from '../src/editing/crossfade.ts';
import { SoundLibraryNode } from '../src/sfx/index.ts';
import { SOUNDS } from '../src/sfx/library.ts';

describe('sound library', () => {
  test('every sound of the list has a name of its own, and its hit inside it', () => {
    expect(new Set(SOUNDS.map((sound) => sound.id)).size).toBe(SOUNDS.length);
    for (const sound of SOUNDS) {
      expect(sound.id).toMatch(/^[a-z0-9-]+$/);
      expect(sound.hit).toBeGreaterThanOrEqual(0);
      expect(sound.hit).toBeLessThan(sound.duration);
    }
    expect(sourcePorts(SoundLibraryNode).map((port) => port.name)).toEqual(['audio', 'hit']);
  });

  test('the hit of a transition sound lands on the given second', () => {
    expect(hitChain(2, 3.5, 0.5, -6)).toContain('adelay=3000:all=1');
    // A riser longer than what is before the transition starts from its middle.
    expect(hitChain(2, 1, 3.42, -6)).toContain('atrim=start=2.420');
    expect(CrossfadeNode.defaults.sfx).toBe('none');
    const listed = CrossfadeNode.params.sfx.control;
    expect(listed.type === 'select' && listed.options.some((option) => option.value === 'mechanical-keyboard')).toBe(false);
  });
});

describe('sealed library', () => {
  const sounds = new Map([['one', Buffer.from('first sound')], ['two', Buffer.from('second')]]);

  test('opens with its password and with no other', async () => {
    const pack = readPack(await writePack(sounds, 'a long enough phrase'));
    const key = await deriveKey('a long enough phrase', pack.header.salt);
    expect(pack.header.files.map((file) => openEntry(pack.bodies, file, key)?.toString())).toEqual(['first sound', 'second']);
    const wrong = await deriveKey('a long enough phrasE', pack.header.salt);
    expect(openEntry(pack.bodies, pack.header.check, wrong)).toBeNull();
    // Nothing of a sound is readable in the file.
    expect(Buffer.concat([pack.bodies]).includes('first sound')).toBe(false);
  });

  test('a sound moved under another name does not open', async () => {
    const pack = readPack(await writePack(sounds, 'a long enough phrase'));
    const key = await deriveKey('a long enough phrase', pack.header.salt);
    expect(openEntry(pack.bodies, { ...pack.header.files[0]!, id: 'two' }, key)).toBeNull();
  });

  test('the pack of the repository, when there is one, has every sound', async () => {
    const file = Bun.file(resolve(import.meta.dir, '../sfx.pack'));
    if (!(await file.exists())) return;
    const { header } = readPack(Buffer.from(await file.arrayBuffer()));
    expect(header.files.map((entry) => entry.id)).toEqual(SOUNDS.map((sound) => sound.id));
  });
});

describe('stereo position', () => {
  test('a source is heard by the ear it stands next to first and loudest', () => {
    const right = hearing({ x: 0.5, y: 0 }, 10);
    expect(right.right).toBeGreaterThan(right.left * 2);
    expect(right.farEar).toBe('left');
    expect(right.delay).toBeGreaterThan(15);
    const ahead = hearing({ x: 0, y: 0.5 }, 10);
    expect(ahead.left).toBeCloseTo(ahead.right);
    expect(ahead.delay).toBe(0);
    expect(ahead.behind).toBeCloseTo(0);
    expect(hearing({ x: 0, y: -0.5 }, 10).behind).toBeLessThan(-5);
    const far = hearing({ x: 0, y: 1 }, 40);
    expect(far.level).toBeLessThan(ahead.level);
    // The echo of the place fades less than the sound itself.
    expect(far.send).toBeGreaterThan(far.level);
  });

  test('an open field has no echo, a room does', () => {
    const points = [{ x: -0.5, y: 0 }, { x: 0.5, y: 0 }];
    expect(positionGraph(points, 'field', 100).join(';')).not.toContain('afir');
    expect(positionGraph(points, 'room', 0).join(';')).not.toContain('afir');
    const room = positionGraph(points, 'room', 100).join(';');
    expect(room).toContain('afir');
    expect(room).toContain('[d0][d1][wet]amix=inputs=3');
    expect(StereoPositionNode.paramsSchema.safeParse({ scene: [{ x: 2, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 0 }] }).success).toBe(false);
  });
});

describe('dry voice', () => {
  test('what is turned down to nothing is left out', () => {
    const off = dryVoiceGraph({ room: 'room', echo: 0, noise: 0, warmth: 0, alive: 0 }, 2).join(';');
    for (const filter of ['afir', 'anoisesrc', 'acompressor', 'eval=frame']) expect(off).not.toContain(filter);
    const all = dryVoiceGraph({ room: 'hall', echo: 30, noise: 30, warmth: 40, alive: 30 }, 2).join(';');
    for (const filter of ['afir', 'anoisesrc', 'acompressor', 'eval=frame']) expect(all).toContain(filter);
  });
});
