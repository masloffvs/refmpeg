import type { UpdateDTO } from '@remppeg/protocol';

/** What the banner says; `done` asks to reload. */
export type UpdateNotice = UpdateDTO['phase'] | 'done' | null;

/** `answer` is what the server said about an update, or `unreachable` when it said nothing. */
export function nextNotice(shown: UpdateNotice, answer: UpdateDTO | null | 'unreachable'): UpdateNotice {
  // The API is replaced while the server restarts, so silence in the middle of an update is that.
  if (answer === 'unreachable') return shown === 'building' ? 'restarting' : shown;
  if (answer) return answer.phase;
  // Over. A build that failed changed nothing; after a restart this page is the old version.
  return shown === 'restarting' || shown === 'done' ? 'done' : null;
}
