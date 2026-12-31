import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * Asks again and again while the page is looked at. A failed try keeps the last good answer.
 * The second value asks right now.
 */
export function usePoll<T>(load: () => Promise<T>, everyMs: number): [T | null, () => void, Error | null] {
  const [value, setValue] = useState<T | null>(null);
  const [failure, setFailure] = useState<Error | null>(null);
  const [round, setRound] = useState(0);
  const latest = useRef(load);
  latest.current = load;

  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const ask = async () => {
      if (!document.hidden) {
        try {
          const next = await latest.current();
          if (!active) return;
          setValue(() => next);
          setFailure(null);
        } catch (error) {
          if (active) setFailure(error as Error);
        }
      }
      // The next question waits for the answer, so a slow server is not asked twice at once.
      if (active) timer = setTimeout(ask, everyMs);
    };
    void ask();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [everyMs, round]);

  return [value, useCallback(() => setRound((n) => n + 1), []), failure];
}
