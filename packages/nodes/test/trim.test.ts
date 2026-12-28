import { describe, expect, test } from 'bun:test';
import { targetPorts } from '@remppeg/node-sdk';
import { TrimNode } from '../src/editing/trim.ts';

describe('trim', () => {
  test('its times can come by wires', () => {
    const wired = targetPorts(TrimNode).filter((port) => port.source === 'param');
    expect(wired.map((port) => [port.handle, port.kind])).toEqual([['param:start', 'number'], ['param:end', 'number']]);
  });

  test('an end of zero means the end of the video', () => {
    expect(TrimNode.validate({ start: 7, end: 0, accurate: true })).toBeNull();
    expect(TrimNode.validate({ start: 7, end: 5, accurate: true })).toBe('End должен быть больше Start');
  });
});
