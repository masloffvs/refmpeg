import { expect, test } from 'bun:test';
import { createRegistry, nodeIssues, sourcePorts, targetPorts, type AnyNodeDefinition, type Graph } from '@remppeg/node-sdk';
import catalog from '../../../scripts/models/catalog.json' with { type: 'json' };
import {
  apipassModel, apipassResult, buildInput, defineModel, falSource, hubMappings, huggingFaceModel, pickProvider, readModel, readOutput, registry, tookenModel,
  replicateSource,
} from '../src/index.ts';

const nanoBanana = registry.get('ai.nano-banana')!;
const fal = (id: string) => readModel(falSource(catalog.fal.find((entry) => entry.endpoint_id === id)!)!);
const replicate = (id: string) =>
  readModel(replicateSource(catalog.replicate.find((entry) => `${entry.owner}/${entry.name}` === id)!)!);
const handles = (node: AnyNodeDefinition) => ({
  in: targetPorts(node).filter((port) => port.source === 'input').map((port) => port.name),
  out: sourcePorts(node).map((port) => `${port.name}:${port.kind}`),
});

test('every model of the catalogue becomes a node', () => {
  const nodes = [...catalog.fal.map((entry) => fal(entry.endpoint_id)), ...catalog.replicate.map((entry) => replicate(`${entry.owner}/${entry.name}`))].map(defineModel);
  for (const node of nodes) {
    const all = [...targetPorts(node), ...sourcePorts(node)].map((port) => port.handle);
    expect(new Set(all).size).toBe(all.length);
    expect(sourcePorts(node).length).toBeGreaterThan(0);
    expect(node.paramsSchema.safeParse(node.defaults).success).toBe(true);
    expect(node.runtime).toBe('remote');
  }
  expect(() => createRegistry(nodes)).not.toThrow();
});

test('a video model takes pictures and gives a video', () => {
  const node = defineModel(fal('fal-ai/kling-video/v2.5-turbo/pro/image-to-video'));
  expect(handles(node)).toEqual({ in: ['image_url', 'tail_image_url'], out: ['video:video'] });
  expect(node.inputs.image_url).toMatchObject({ kind: 'image' });
  expect(node.inputs.image_url!.optional).toBeFalsy();
  expect(node.inputs.tail_image_url!.optional).toBe(true);
  expect(node.params.duration!.control.type).toBe('select');
  expect(node.validate({ ...node.defaults, prompt: ' ' })).toContain('Заполните');
  expect(node.validate({ ...node.defaults, prompt: 'a cat' })).toBeNull();
});

test('a list of pictures becomes a growing row of inputs and goes out as an array', () => {
  const manifest = fal('fal-ai/nano-banana/edit');
  const node = defineModel(manifest);
  expect(handles(node).in.slice(0, 2)).toEqual(['image_urls.1', 'image_urls.2']);
  const [a, b] = [{ path: 'a' }, { path: 'b' }];
  const body = buildInput(manifest, { 'image_urls.1': a, 'image_urls.3': b }, { ...node.defaults, prompt: 'x' });
  expect(body.image_urls).toEqual([a, b]);
  expect(body.prompt).toBe('x');
  // Fields nobody touched and the provider has no default for are left out.
  expect('seed' in body).toBe(false);
});

test('nested settings go where the provider expects them, untouched optional objects stay home', () => {
  const manifest = fal('fal-ai/minimax/speech-02-hd');
  const { defaults } = defineModel(manifest);
  const calm = buildInput(manifest, {}, { ...defaults, text: 'hi' });
  expect(calm.text).toBe('hi');
  expect('pronunciation_dict' in calm).toBe(false);
  const fast = buildInput(manifest, {}, { ...defaults, text: 'hi', 'voice_setting.speed': 1.5 }) as { voice_setting: object };
  expect(fast.voice_setting).toMatchObject({ speed: 1.5 });
});

test('selects keep the type the provider wants', () => {
  const manifest = replicate('nightmareai/real-esrgan');
  expect(manifest.version).toBe('real-esrgan-version');
  expect(typeof buildInput(manifest, {}, defineModel(manifest).defaults).scale).toBe('number');
  expect(replicate('black-forest-labs/flux-schnell').version).toBeNull();
});

test('answers of every shape are read', () => {
  const read = (manifest: ReturnType<typeof fal>, answer: unknown) => readOutput(manifest, answer);
  expect(read(fal('bytedance/seedance-2.6/text-to-video'), { video: { url: 'https://v' }, seed: 5 })).toEqual({ video: 'https://v', seed: 5 });
  expect(read(replicate('black-forest-labs/flux-schnell'), ['https://1', 'https://2'])).toEqual({ 'output.1': 'https://1', 'output.2': 'https://2' });
  // One file where the schema promises a list.
  expect(read(replicate('black-forest-labs/flux-schnell'), 'https://1')).toEqual({ 'output.1': 'https://1' });
  expect(read(replicate('nightmareai/real-esrgan'), 'https://up')).toEqual({ output: 'https://up' });
  expect(read(fal('fal-ai/trellis-2'), { model_glb: { url: 'https://glb' } })).toEqual({ model_glb: 'https://glb' });
  const whisper = read(replicate('openai/whisper'), { transcription: 'hi', segments: [{ id: 0 }], srt_file: null });
  expect(whisper).toEqual({ transcription: 'hi', segments: '[{"id":0}]' });
  expect(read(replicate('openai/whisper'), null)).toEqual({});
});

test('a Hugging Face node follows from the task of the model', () => {
  for (const { id, pipeline_tag } of catalog.hub) {
    const node = defineModel(huggingFaceModel(id, pipeline_tag));
    expect(node.id).toBe(`huggingface:${id}`);
    expect(node.paramsSchema.safeParse(node.defaults).success).toBe(true);
    expect(node.params.account!.control).toMatchObject({ type: 'account', provider: 'huggingface' });
  }
  const manifest = huggingFaceModel('a/b', 'image-to-video');
  expect(handles(defineModel(manifest))).toEqual({ in: ['image'], out: ['video:video'] });
  const { defaults } = defineModel(manifest);
  const picture = { path: 'a' };
  expect(buildInput(manifest, { image: picture }, defaults)).toEqual({ image: picture });
  expect(buildInput(manifest, { image: picture }, { ...defaults, extra: '{"fps":8}' }).extra).toEqual({ fps: 8 });
});

test('a model goes to a provider that queues, if one has it', () => {
  const [flux, , voice] = catalog.hub;
  expect(pickProvider(hubMappings(flux!.inferenceProviderMapping), 'text-to-image')?.provider).toBe('fal-ai');
  // The same list as an object, which is how the Hub describes a single model.
  const asObject = Object.fromEntries(voice!.inferenceProviderMapping.map(({ provider, ...rest }) => [provider, rest]));
  expect(pickProvider(hubMappings(asObject), 'text-to-speech')?.providerId).toBe('fal-ai/voice');
  expect(pickProvider(hubMappings(catalog.hub.at(-1)!.inferenceProviderMapping), 'text-to-image')).toBeNull();
});

const apipass = (name: string) => apipassModel(catalog.apipass.find((entry) => entry.name === name)!)!;

test('an ApiPass node follows from the form of the model and its task', () => {
  const painter = apipass('mock/painter');
  const node = defineModel(painter);
  expect(node.id).toBe('apipass:mock/painter');
  expect(handles(node)).toEqual({ in: ['image_input.1', 'image_input.2', 'image_input.3'], out: ['image:image'] });
  // The demo prompt of the form is not prefilled.
  expect(node.defaults.prompt).toBe('');
  const { defaults } = node;
  expect(buildInput(painter, {}, { ...defaults, prompt: 'p' })).toEqual({ prompt: 'p', aspect_ratio: '1:1', google_search: false, $channel: 'auto' });
  expect(handles(defineModel(apipass('mock-video'))).out).toEqual(['video:video', 'last_frame:image']);
  // An address typed into a text box is still a file.
  expect(apipass('mock/transcribe').fields[0]).toMatchObject({ name: 'audio_url', type: 'media', accepts: ['audio'], required: true });
  expect(apipass('suno/generate').outputs.map((output) => output.name)).toEqual(['audio', 'task_id', 'data']);
  expect(handles(defineModel(apipass('mock-chat')))).toEqual({ in: ['image'], out: ['text:string'] });
  expect(apipassModel({ name: 'mock/blank', task_type: 'text-to-image' })).toBeNull();
});

test('the result of an ApiPass task is sorted by what the files are', () => {
  expect(apipassResult('{"resultUrls":["https://x/a.mp4","https://x/last.png"]}', 'image-to-video')).toMatchObject({
    video: ['https://x/a.mp4'], image: ['https://x/last.png'],
  });
  const songs = { data: [{ audio_url: 'https://x/1.mp3', source_audio_url: 'https://y/1.mp3', image_url: 'https://x/1.jpeg' }] };
  expect(apipassResult(songs, 'text-to-music')).toMatchObject({ audio: ['https://x/1.mp3'], image: ['https://x/1.jpeg'] });
  expect(apipassResult({ resultObject: { text: 'said' } }, 'speech-to-text').text).toBe('said');
  expect(apipassResult({ resultUrls: ['https://x/model.zip'] }, 'image-to-3d').file).toBe('https://x/model.zip');
  expect(apipassResult({ resultUrls: ['https://x/noext'] }, 'text-to-image').image).toEqual(['https://x/noext']);
  expect(apipassResult({ data: { personaId: 'p1' } }, 'text-to-music').text).toBe('p1');
});

test('a node that costs money does not run without an account', () => {
  const node = defineModel(replicate('black-forest-labs/flux-schnell'));
  const known = createRegistry([node]);
  const graph = (account: string | null): Graph => ({
    version: 1, edges: [],
    nodes: [{ id: 'a', type: node.id, position: { x: 0, y: 0 }, params: { ...node.defaults, prompt: 'x', account } }],
  });
  const issues = (account: string | null) => nodeIssues(known, graph(account), graph(account).nodes[0]!);
  expect(issues(null)[0]?.message).toContain('аккаунт');
  expect(issues(crypto.randomUUID())).toEqual([]);
});

test('Nano Banana refuses what the chosen model cannot do', () => {
  const says = (params: object) => nanoBanana.validate({ ...nanoBanana.defaults, prompt: 'x', ...params });
  expect(says({})).toBeNull();
  expect(says({ prompt: '' })).toContain('Prompt');
  expect(says({ size: '8K' })).toBeNull();
  expect(says({ size: '8K', model: 'gemini-3-pro-image' })).toContain('8K');
  expect(says({ aspectRatio: '8:1', model: 'gemini-3-pro-image' })).toContain('8:1');
  expect(says({ aspectRatio: '21:9', model: 'gemini-3-pro-image' })).toBeNull();
  expect(says({ background: 'transparent', model: 'gemini-nano-banana-2.1' })).toContain('Фон');
});

test('a Tooken node follows from what its catalogue says about the model', () => {
  const film = tookenModel({
    id: 'veo', display_name: 'Veo', vendor: 'Google',
    providers: [{ media: { unit: 'second', price: 0.069, seconds: [4, 6, 8], first_frame: true }, capabilities: { endpoints: ['/v1/videos'] } }],
  })!;
  expect(film).toMatchObject({ type: 'tooken:veo', version: 'image-to-video', description: 'Google · $0.069 за секунду видео' });
  expect(handles(defineModel(film))).toEqual({ in: ['image'], out: ['video:video'] });
  expect(buildInput(film, {}, { prompt: 'a fox', seconds: '8', aspect_ratio: '9:16' })).toEqual({ prompt: 'a fox', seconds: 8, aspect_ratio: '9:16' });

  const talker = tookenModel({
    id: 'talker',
    providers: [
      { rates: [2, 10, 0.2], capabilities: { endpoints: ['/v1/chat/completions'] } },
      { rates: [0.2, 1, 0.02], capabilities: { endpoints: ['/v1/chat/completions'] } },
    ],
  })!;
  expect(talker).toMatchObject({ version: 'text-to-text', description: 'от $0.2 / $1 за миллион токенов (вход / ответ)' });
  // A model that does not see has no input for a picture.
  expect(handles(defineModel(talker))).toEqual({ in: [], out: ['text:string'] });

  expect(tookenModel({ id: 'tts', providers: [{ capabilities: { endpoints: ['/v1/audio/speech'] } }] })).toBeNull();
  expect(tookenModel({ id: 'off', api_disabled: true, providers: [{ capabilities: { endpoints: ['/v1/videos'] } }] })).toBeNull();
});
