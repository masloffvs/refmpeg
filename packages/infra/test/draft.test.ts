import { describe, expect, test } from 'bun:test';
import { registry } from '@remppeg/nodes';
import { createInvocation, draftOf } from '../src/invocation.ts';

const invocation = (id: string, params: Record<string, unknown>, draft = true) => {
  const definition = registry.get(id)!;
  const media = {
    'in:video': {
      kind: 'video' as const, hash: 'v', s3Key: 'v', mimeType: 'video/mp4', thumbKey: null, previewKey: null,
      info: {
        duration: 1, width: 2, height: 2, fps: 30, hasVideo: true, hasAudio: true, videoCodec: null, audioCodec: null,
        pixelFormat: null, sampleRate: null, bitrate: null, format: '', size: 1,
      },
    },
  };
  return createInvocation(definition, params, definition.inputs.video ? media : {}, () => undefined, { draft });
};

describe('what a draft render puts in place of a node', () => {
  test('a node that pays gets a stand-in filed apart from the real result', () => {
    const real = invocation('ai.translate', { text: 'hi', account: '11111111-1111-4111-8111-111111111111' });
    const draft = draftOf(real)!;
    expect(draft.draft).toBe(true);
    expect(draft.params.account).toBeNull();
    expect(draft.inputHash).not.toBe(real.inputHash);
    // Who would have paid does not matter, and nobody has to be named.
    expect(draftOf(invocation('ai.translate', { text: 'hi' }))!.inputHash).toBe(draft.inputHash);
    expect(() => invocation('ai.translate', { text: 'hi' }, false)).toThrow('аккаунт');
  });

  test('a node that also works without an account is run that way', () => {
    const paying = draftOf(invocation('reels.smart-zoom', { account: '11111111-1111-4111-8111-111111111111' }))!;
    const free = invocation('reels.smart-zoom', {});
    expect(paying.draft).toBeUndefined();
    expect(paying.params.account).toBeNull();
    expect(paying.inputHash).toBe(free.inputHash);
    expect(draftOf(free)).toBeNull();
  });

  test('a node that pays nobody is left as it is', () => {
    expect(draftOf(invocation('value.text', { value: 'x' }))).toBeNull();
  });
});
