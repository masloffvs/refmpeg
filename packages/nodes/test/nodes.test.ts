import { expect, test } from 'bun:test';
import {
  sourcePorts, targetPorts, visiblePorts, type MediaInfo, type PortKind, type ProcessingContext,
} from '@remppeg/node-sdk';
import { FFmpegCommand, type FFmpegInvocation } from '@remppeg/node-sdk/ffmpeg';
import { tempoFilter } from '../src/filters.ts';
import { registry } from '../src/index.ts';

test('atempo is chained below 0.5 and multiplies back to the factor', () => {
  for (const factor of [0.25, 0.3, 0.5, 1, 1.5, 4]) {
    const parts = tempoFilter(factor).split(',').map((part) => Number(part.replace('atempo=', '')));
    expect(parts.every((part) => part >= 0.5)).toBe(true);
    expect(parts.reduce((a, b) => a * b, 1)).toBeCloseTo(factor, 4);
  }
});

test('every node has a description and unique handles', () => {
  for (const node of registry.all) {
    expect(node.meta.description.length).toBeGreaterThan(0);
    const handles = [...targetPorts(node), ...sourcePorts(node)].map((port) => port.handle);
    expect(new Set(handles).size).toBe(handles.length);
  }
});

test('there is a way between the media kinds people mix up', () => {
  const pairs: [PortKind, PortKind][] = [
    ['audio', 'video'], ['video', 'audio'], ['video', 'image'], ['image', 'video'], ['number', 'string'],
  ];
  for (const [from, to] of pairs) expect(registry.adapters(from, [to]).length).toBeGreaterThan(0);
});

test('a sequence joins its files in order, whatever order they were linked in', async () => {
  const track = (name: string) => ({
    kind: 'audio' as const, path: `/${name}.flac`, hash: name, info: { duration: 2, hasAudio: true } as MediaInfo,
  });
  const node = registry.get('audio.sequence')!;
  let command: FFmpegInvocation | undefined;
  await node.processing({
    inputs: { e: track('last'), b: track('second'), a: track('first') },
    params: {},
    ctx: {
      tempFile: () => '/out.flac',
      ffmpeg: () => new FFmpegCommand(async (invocation) => void (command = invocation)),
    } as unknown as ProcessingContext,
  });
  expect(command!.inputPaths).toEqual(['/first.flac', '/second.flac', '/last.flac']);
  expect(command!.args.join(' ')).toContain('[a0][a1][a2]concat=n=3:v=0:a=1[a]');
  expect(command!.expectedDuration).toBe(6);
});

test('a sequence shows one free port after the last linked one', () => {
  const ports = targetPorts(registry.get('video.concat')!);
  const shown = (...linked: string[]) => visiblePorts(ports, linked).map((port) => port.name).join('');
  expect(shown()).toBe('ab');
  expect(shown('in:a')).toBe('ab');
  expect(shown('in:a', 'in:b')).toBe('abc');
  expect(shown('in:a', 'in:e')).toBe('abcdef');
  expect(shown('in:z')).toHaveLength(26);
});
