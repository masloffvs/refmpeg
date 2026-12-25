import { expect, test } from 'bun:test';
import { sourcePorts, targetPorts, type PortKind } from '@remppeg/node-sdk';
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
