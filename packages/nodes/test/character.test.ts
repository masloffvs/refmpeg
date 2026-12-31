import { describe, expect, test } from 'bun:test';
import type { CharacterValue, CharacterView, MediaFile, ModelCall, ProcessingContext } from '@remppeg/node-sdk';
import { photoPrompts, registry } from '../src/index.ts';
import { pickPhotos, SCENE_MODELS, sceneModel, scenePrompt, type SceneProvider } from '../src/character/index.ts';

const picture = (path: string, width = 1000, height = 1000): MediaFile<'image'> => ({
  kind: 'image',
  path,
  hash: path,
  info: {
    duration: null, width, height, fps: null, hasVideo: true, hasAudio: false, videoCodec: 'mjpeg',
    audioCodec: null, pixelFormat: 'yuvj420p', sampleRate: null, bitrate: null, format: '', size: 1,
  },
});
const photo = (view: CharacterView, path: string = view) => ({ view, file: picture(path) });
const anna: CharacterValue = {
  kind: 'character', hash: 'h', name: 'Анна', description: ' рыжие волосы ',
  photos: [photo('full'), photo('face'), photo('face', 'face-2')],
};

const node = registry.get('character.scene')!;

/** Runs the node with a provider that only writes down what it is asked. */
async function draw(params: Record<string, unknown>, background?: MediaFile, answer?: unknown) {
  const calls: ModelCall[] = [];
  const downloaded: string[] = [];
  const answers: Record<SceneProvider, unknown> = {
    gemini: { images: ['data:draft', 'data:final'], text: '' },
    fal: { images: [{ url: 'https://fal/out.png' }] },
    replicate: ['https://replicate/out.png'],
    apipass: { image: ['https://apipass/out.png'] },
  };
  const ctx = {
    callModel: async (call: ModelCall) => {
      calls.push(call);
      return answer ?? answers[call.provider as SceneProvider];
    },
    download: async (url: string) => {
      downloaded.push(url);
      return '/out.png';
    },
  } as unknown as ProcessingContext;
  const outputs = await node.processing({
    inputs: { character: anna, background },
    params: { ...node.defaults, account: 'a', prompt: 'в кафе', ...params },
    ctx,
  });
  return { outputs, call: calls[0]!, downloaded };
}

describe('the photos a model gets', () => {
  test('one of every view first, the closest to the face ahead, then the second ones', () => {
    expect(pickPhotos(anna.photos, 9).map((one) => one.file.path)).toEqual(['face', 'full', 'face-2']);
    expect(pickPhotos(anna.photos, 2).map((one) => one.file.path)).toEqual(['face', 'full']);
    expect(pickPhotos([], 3)).toEqual([]);
  });

  test('the prompt says what each picture is and which one is the place', () => {
    const prompt = scenePrompt(anna, ['face', 'full'], 'в кафе', true);
    expect(prompt).toContain('image 1 is the close-up of the face, image 2 is the full body');
    expect(prompt).toContain('Image 3 is the background');
    expect(prompt).toContain('Description of the character: рыжие волосы');
    expect(prompt).toContain('Scene: в кафе');
    const bare = scenePrompt({ description: '' }, ['face'], '', false);
    expect(bare).not.toContain('background, not');
    expect(bare).not.toContain('Description');
    expect(bare).not.toContain('Scene:');
  });
});

describe('a character in a scene', () => {
  test('a model left over from another provider is replaced by one of the chosen provider', () => {
    expect(sceneModel('fal', 'gemini-3-pro-image').label).toBe('Nano Banana Pro');
    expect(sceneModel('fal', 'gemini-3-pro-image').provider).toBe('fal');
    expect(sceneModel('replicate', 'bytedance/seedream-4').label).toBe('Seedream 4');
  });

  test('every model is asked through its own provider, and its answer is read', async () => {
    for (const [id, model] of Object.entries(SCENE_MODELS)) {
      const { call, downloaded, outputs } = await draw({ provider: model.provider, model: id });
      expect(call.provider).toBe(model.provider);
      expect(call.accountId).toBe('a');
      expect(downloaded).toHaveLength(1);
      expect(outputs.image).toBe('/out.png');
    }
    expect((await draw({})).downloaded).toEqual(['data:final']);
  });

  test('the background goes last and shapes the picture', async () => {
    const { call } = await draw({ provider: 'fal', model: 'fal-ai/nano-banana/edit' }, picture('room', 1920, 1080));
    const input = call.input as { image_urls: MediaFile[]; aspect_ratio: string; prompt: string };
    expect(input.image_urls.map((file) => file.path)).toEqual(['face', 'full', 'face-2', 'room']);
    expect(input.aspect_ratio).toBe('16:9');
    expect(input.prompt).toContain('Image 4 is the background');
    expect(((await draw({ provider: 'fal', model: 'fal-ai/nano-banana/edit' })).call.input as typeof input).aspect_ratio).toBe('9:16');
  });

  test('a scene or a background is needed, and silence of a model is an error', async () => {
    expect(draw({ prompt: '  ' })).rejects.toThrow('Опишите сцену');
    expect((await draw({ prompt: '' }, picture('room'))).outputs.image).toBe('/out.png');
    expect(draw({}, undefined, { images: [], text: 'no' })).rejects.toThrow('Gemini не нарисовал');
    expect(draw({ provider: 'fal' }, undefined, {})).rejects.toThrow('не вернула картинку');
  });

  test('a size or a shape the model cannot do is said before it is paid for', () => {
    const check = (params: Record<string, unknown>) => node.validate({ ...node.defaults, ...params });
    expect(check({})).toBeNull();
    expect(check({ model: 'gemini-3.1-flash-lite-image', size: '4K' })).toBe('Nano Banana 2 Lite не умеет 4K');
    expect(check({ provider: 'replicate', model: 'bytedance/seedream-4', aspectRatio: '4:5' })).toBe('Seedream 4 не умеет 4:5');
  });
});

test('every view of a character has a prompt of its own, in English', () => {
  const prompts = photoPrompts(' red hair, green eyes ');
  expect(prompts.map((one) => one.view)).toEqual(['face', 'front', 'full', 'quarter', 'profile', 'back', 'other']);
  expect(new Set(prompts.map((one) => one.prompt)).size).toBe(7);
  for (const { prompt } of prompts) {
    expect(prompt).toContain('The character: red hair, green eyes');
    expect(prompt).not.toMatch(/[а-яё]/i);
  }
  // The face comes from words; the others are told to keep to it.
  expect(prompts[0]!.prompt).not.toContain('same person');
  expect(prompts[1]!.prompt).toContain('same person');
  expect(photoPrompts('', { hasPhotos: true, views: ['face'] })).toHaveLength(1);
  expect(photoPrompts('', { hasPhotos: true, views: ['face'] })[0]!.prompt).toContain('same person');
  expect(photoPrompts('', { views: ['face'] })[0]!.prompt).not.toContain('The character:');
});

test('the node "Персонаж" passes its character on', async () => {
  const actor = registry.get('character.actor')!;
  const outputs = await actor.processing({ inputs: {}, params: { character: anna }, ctx: {} as ProcessingContext });
  expect(outputs.character).toBe(anna);
});
