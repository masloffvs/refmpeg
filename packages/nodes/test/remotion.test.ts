import { expect, test } from 'bun:test';
import { sourcePorts, targetPorts, type MediaFile, type ProjectRender } from '@remppeg/node-sdk';
import fixture from '../../../scripts/remotion-fixture/remppeg.json' with { type: 'json' };
import { defineRemotion, readProject, REMOTION_PROMPT, type RemotionManifest } from '../src/index.ts';

const SHA = 'a'.repeat(64);
const read = (change: object = {}, compositions = ['Main']) => readProject({ ...fixture, ...change }, SHA, compositions);
const manifest = read() as RemotionManifest;

test('remppeg.json becomes a node with ports and settings', () => {
  const node = defineRemotion(manifest);
  expect(node.id).toBe('remotion:e2e-card');
  expect(targetPorts(node).map((port) => port.handle)).toEqual(
    expect.arrayContaining(['in:clip', 'in:logo', 'param:title', 'param:width', 'param:duration']),
  );
  expect(sourcePorts(node).map((port) => `${port.name}:${port.kind}`)).toEqual(['video:video', 'overlay:video', 'poster:image']);
  expect(node.paramsSchema.safeParse(node.defaults).success).toBe(true);
  // Another archive must not be answered from the cache of the old one.
  expect(defineRemotion({ ...manifest, archive: 'b'.repeat(64) }).version).not.toBe(node.version);
});

test('ports and settings keep the order of the file, whatever the database does with the keys', () => {
  const shuffled = (record: object) => Object.fromEntries(Object.entries(record).reverse());
  const stored = { ...manifest, inputs: shuffled(manifest.inputs), outputs: shuffled(manifest.outputs) } as RemotionManifest;
  const node = defineRemotion(stored);
  expect(Object.keys(node.outputs)).toEqual(['video', 'overlay', 'poster']);
  expect(Object.keys(node.params).slice(0, 2)).toEqual(['title', 'accent']);
});

test('a mistake in remppeg.json is named', () => {
  expect(read({ name: 'Lower Third' })).toContain('name');
  expect(read({ inputs: { width: { type: 'number' } } })).toContain('занято');
  expect(read({ inputs: { side: { type: 'select', options: ['a'], default: 'b' } }, size: {} })).toContain('options');
  expect(read({ size: { from: 'title' } })).toContain('size.from');
  expect(read({ outputs: {} })).toContain('выход');
  expect(read({ extra: 1 })).toContain('remppeg.json');
  expect(read({}, ['Other'])).toContain('«Main»');
});

test('the size comes from the fields, then from the followed input, then from the composition', async () => {
  const node = defineRemotion(manifest);
  const clip: MediaFile = {
    kind: 'video', path: '/clip.mp4', hash: 'h',
    info: { width: 1080, height: 1920, fps: 25, duration: 4 } as MediaFile['info'],
  };
  const render = async (inputs: object, params: object) => {
    let asked: ProjectRender | undefined;
    await node.processing({
      inputs,
      params: { ...node.defaults, ...params },
      ctx: { renderProject: async (call: ProjectRender) => ((asked = call), {}) } as never,
    });
    return asked!;
  };
  expect((await render({}, {})).size).toEqual({ width: null, height: null, fps: null, duration: null });
  const followed = await render({ clip }, { height: 720 });
  expect(followed.size).toEqual({ width: 1080, height: 720, fps: 25, duration: 4 });
  // An unconnected input is null, so the sample of the project does not slip into the result.
  expect(followed.props).toMatchObject({ logo: null, title: 'Hello' });
  expect(followed.props).not.toHaveProperty('width');
});

test('the prompt tells about everything a project needs', () => {
  for (const word of ['remppeg.json', 'staticFile', 'useVideoConfig', 'transparent', 'outputs']) expect(REMOTION_PROMPT).toContain(word);
});
