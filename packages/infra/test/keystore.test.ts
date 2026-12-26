import { expect, test } from 'bun:test';
import { randomBytes } from 'node:crypto';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { keyErrorFrom } from '../src/providers.ts';
import { ensureMasterKey, fingerprint, readMasterKey, seal, unseal } from '../src/secret-box.ts';

test('a sealed key opens only with the same master key and in the same row', () => {
  const master = randomBytes(32);
  const sealed = seal(master, 'fal-id:secret', 'row-1');
  expect(sealed).not.toContain('secret');
  expect(seal(master, 'fal-id:secret', 'row-1')).not.toBe(sealed);
  expect(unseal(master, sealed, 'row-1')).toBe('fal-id:secret');
  expect(() => unseal(master, sealed, 'row-2')).toThrow();
  expect(() => unseal(randomBytes(32), sealed, 'row-1')).toThrow();
  expect(fingerprint(master, 'a')).toBe(fingerprint(master, 'a'));
  expect(fingerprint(master, 'a')).not.toBe(fingerprint(randomBytes(32), 'a'));
});

test('processes that start together agree on one master key', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'keystore-'));
  try {
    await expect(readMasterKey(dir)).rejects.toThrow();
    const keys = await Promise.all(Array.from({ length: 8 }, () => ensureMasterKey(dir)));
    expect(new Set(keys.map((key) => key.toString('hex'))).size).toBe(1);
    expect(await readMasterKey(dir)).toEqual(keys[0]!);
    expect(await readdir(dir)).toEqual(['master.key']);
  } finally {
    await rm(dir, { recursive: true });
  }
});

test('answers of the providers are told apart', () => {
  const reason = (...args: Parameters<typeof keyErrorFrom>) => keyErrorFrom(...args)?.reason ?? null;
  // Real answers to a wrong key.
  expect(reason(400, '{"error":{"message":"API key not valid.","details":[{"reason":"API_KEY_INVALID"}]}}')).toBe('invalid');
  expect(reason(401, '{"error":{"type":"authorization_error","message":"Invalid API key"}}')).toBe('invalid');
  expect(reason(403, '{"detail":"User is locked. Reason: Exhausted balance."}')).toBe('exhausted');
  expect(reason(429, '{"error":{"code":"insufficient_quota"}}')).toBe('exhausted');
  expect(reason(401, '{"detail":{"status":"quota_exceeded"}}')).toBe('exhausted');
  expect(reason(401, '{"detail":{"status":"missing_permissions"}}')).toBeNull();
  expect(keyErrorFrom(429, '{"retryDelay": "34s"}')?.retryAfter).toBe(34);
  expect(keyErrorFrom(429, '', '12')?.retryAfter).toBe(12);
  expect(keyErrorFrom(429, '')?.retryAfter).toBeNull();
  // The prompt or the provider is to blame, another key would not help.
  expect(reason(422, '{"detail":"prompt is required"}')).toBeNull();
  expect(reason(400, '{"error":{"message":"Invalid argument"}}')).toBeNull();
  expect(reason(503, '')).toBeNull();
});
