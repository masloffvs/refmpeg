import { describe, expect, test } from 'bun:test';
import { nextNotice } from '../src/lib/update.ts';

const mark = (phase: 'building' | 'restarting') => ({ phase, since: '2026-01-01T00:00:00Z' });

describe('update notice', () => {
  test('follows the update from the build to the reload', () => {
    let shown = nextNotice(null, mark('building'));
    expect(shown).toBe('building');
    shown = nextNotice(shown, 'unreachable');
    expect(shown).toBe('restarting');
    shown = nextNotice(shown, mark('restarting'));
    expect(nextNotice(shown, null)).toBe('done');
    expect(nextNotice('done', null)).toBe('done');
  });

  test('a build that failed leaves nothing behind', () => {
    expect(nextNotice('building', null)).toBeNull();
  });

  test('a lost connection alone is not an update', () => {
    expect(nextNotice(null, 'unreachable')).toBeNull();
    expect(nextNotice('done', 'unreachable')).toBe('done');
  });
});
