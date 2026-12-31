import { describe, expect, test } from 'bun:test';
import type { AnyNodeDefinition, MediaFile, ProcessingContext } from '@remppeg/node-sdk';
import { FFmpegCommand, type FFmpegInvocation } from '@remppeg/node-sdk/ffmpeg';
import { registry } from '../src/index.ts';
import { draftSeconds, draftSize, draftWords, standInFor, wrap } from '../src/draft/index.ts';

const file = (kind: MediaFile['kind'], info: Partial<MediaFile['info']> = {}): MediaFile => ({
  kind,
  path: `/in/${kind}`,
  hash: kind,
  info: {
    duration: kind === 'image' ? null : 3, width: kind === 'audio' ? null : 640, height: kind === 'audio' ? null : 360,
    fps: kind === 'video' ? 30 : null, hasVideo: kind !== 'audio', hasAudio: kind !== 'image', videoCodec: null,
    audioCodec: null, pixelFormat: null, sampleRate: null, bitrate: null, format: '', size: 1, ...info,
  },
});

/** A context that only writes down what it is asked to do. */
function fake() {
  const commands: FFmpegInvocation[] = [];
  const spoken: string[] = [];
  let files = 0;
  const refuse = () => { throw new Error('a draft must not ask a provider'); };
  const ctx = {
    draft: true,
    callModel: refuse,
    download: refuse,
    tempFile: (extension: string) => `/tmp/${files++}${extension}`,
    writeText: async (extension: string) => `/tmp/${files++}${extension}`,
    speak: async (text: string) => { spoken.push(text); return '/tmp/voice.wav'; },
    ml: async () => ({ data: '/tmp/transcript.json' }),
    readText: async () => JSON.stringify({ segments: [{ start: 0, end: 1, text: ' привет ' }] }),
    ffmpeg: () => new FFmpegCommand(async (command) => void commands.push(command)),
  } as unknown as ProcessingContext;
  return { ctx, commands, spoken };
}

const standIn = async (id: string, inputs: Record<string, unknown> = {}, params: Record<string, unknown> = {}) => {
  const definition = registry.get(id)!;
  const context = fake();
  const outputs = await standInFor(definition, { inputs, params: { ...definition.defaults, ...params }, ctx: context.ctx });
  return { outputs, ...context };
};

describe('draft render', () => {
  test('the size of a picture is read from the many ways of naming it', () => {
    expect(draftSize({ width: 1000, height: 500 }, undefined, [1, 1])).toEqual([1000, 500]);
    expect(draftSize({ aspectRatio: '9:16' }, undefined, [1, 1])).toEqual([720, 1280]);
    expect(draftSize({ image_size: 'landscape_16_9' }, undefined, [1, 1])).toEqual([1280, 720]);
    expect(draftSize({ image_size: 'portrait_4_3' }, undefined, [1, 1])).toEqual([960, 1280]);
    expect(draftSize({ size: '1024*768' }, undefined, [1, 1])).toEqual([1024, 768]);
    expect(draftSize({ size: '1K', aspectRatio: 'auto' }, { width: 4000, height: 2000 }, [1, 1])).toEqual([1920, 960]);
    expect(draftSize({ model: '1:1' }, undefined, [1280, 720])).toEqual([1280, 720]);
  });

  test('the length and the words come from whatever the node has', () => {
    expect(draftSeconds({ duration: '10s' })).toBe(10);
    expect(draftSeconds({ duration: 900 })).toBe(60);
    expect(draftSeconds({ duration: '' })).toBe(5);
    expect(draftWords({}, { sampleText: 'sample', text: ' say ' })).toBe('say');
    expect(draftWords({ text: 'linked' }, { prompt: 'typed' })).toBe('linked');
    expect(draftWords({}, { negative_prompt: 'no' })).toBe('no');
    expect(draftWords({}, { model: 'x' })).toBe('');
    expect(wrap('one two three four five six', 9, 2)).toBe('one two\nthree…');
  });

  test('a picture that comes in goes out stamped', async () => {
    const { outputs, commands } = await standIn('ai.nano-banana', { 'images.1': file('image') }, { prompt: 'cat' });
    expect(outputs.text).toBe('DRAFT RENDER');
    const args = commands[0]!.args.join(' ');
    expect(args).toContain('/in/image');
    expect(args).toContain("text='DRAFT RENDER'");
  });

  test('speech is read out by the free synthesizer, without the marks meant for a model', async () => {
    const said = await standIn('ai.gemini-speech', {}, { text: 'DRAFT RENDER: [laughing] Привет' });
    expect(said.spoken).toEqual(['Draft render. Привет']);
    expect(said.outputs.audio).toEndWith('.m4a');
    // A voice sample is not what has to be said.
    const cloned = await standIn('ai.fish-speech', { sample: file('audio') }, { text: 'hello' });
    expect(cloned.spoken).toEqual(['Draft render. hello']);
    expect(cloned.commands[0]!.args).not.toContain('/in/audio');
  });

  test('text stays text, and speech is transcribed by the Whisper of the server', async () => {
    expect((await standIn('ai.translate', {}, { text: 'привет' })).outputs.text).toBe('DRAFT RENDER: привет');
    expect((await standIn('ai.fish-transcribe', { audio: file('audio') })).outputs.text).toBe('привет');
  });

  test('every node that needs an account has all it must give out', async () => {
    const paid: AnyNodeDefinition[] = registry.all.filter((definition) => definition.runtime === 'remote' && !definition.draftsItself
      && Object.values(definition.params).some(({ control }) => control.type === 'account' && !control.optional));
    expect(paid.length).toBeGreaterThan(3);
    for (const definition of paid) {
      const inputs = Object.fromEntries(Object.entries(definition.inputs).map(([name, port]) => [
        name, port.kind === 'string' ? 'text' : port.kind === 'number' ? 1
          : port.kind === 'character' ? { kind: 'character', photos: [{ view: 'face', file: file('image') }] } : file(port.kind),
      ]));
      const { outputs } = await standIn(definition.id, inputs, { text: 'hi', prompt: 'hi' });
      const owed = Object.entries(definition.outputs).filter(([, port]) => !port.optional).map(([name]) => name);
      expect(Object.keys(outputs)).toEqual(expect.arrayContaining(owed));
    }
  });
});
