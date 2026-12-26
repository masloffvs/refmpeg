import { expect, test } from 'bun:test';
import { sourcePorts, targetPorts, type AnyNodeDefinition } from '@remppeg/node-sdk';
import { registry } from '../src/index.ts';

const node = (id: string) => registry.get(id)!;
const complaint = (definition: AnyNodeDefinition, params: object) =>
  definition.validate({ ...definition.defaults, ...params });
const ports = (definition: AnyNodeDefinition) => ({
  in: targetPorts(definition).map((port) => port.handle),
  out: sourcePorts(definition).map((port) => `${port.handle}:${port.kind}`),
});

test('transcribing, translating and speaking connect into one chain', () => {
  expect(ports(node('ai.fish-transcribe'))).toEqual({ in: ['in:audio'], out: ['out:text:string'] });
  expect(ports(node('ai.translate')).in).toContain('param:text');
  expect(ports(node('ai.fish-speech')).in).toEqual(expect.arrayContaining(['in:sample', 'param:text', 'param:sampleText']));
});

test('the free speech model is not asked for what it refuses', () => {
  const speech = node('ai.fish-speech');
  expect(speech.defaults.model).toBe('s3-pro-free');
  expect(complaint(speech, { text: 'hi' })).toBeNull();
  expect(complaint(speech, { text: 'hi', speed: 1.5 })).toContain('скорость');
  expect(complaint(speech, { text: 'hi', speed: 1.5, model: 's3-pro' })).toBeNull();
  expect(complaint(speech, { text: ' ' })).toContain('Text');
});

test('there is nothing to translate without a text', () => {
  expect(complaint(node('ai.translate'), {})).toContain('Text');
});
