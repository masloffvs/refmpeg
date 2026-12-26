import type { ProviderId } from '@remppeg/protocol';
import type { Fetch } from './proxy.ts';

export type KeyFailure = 'invalid' | 'exhausted' | 'rate-limit';

/** The provider refused the key itself, so the same request may work with another one. */
export class KeyError extends Error {
  override readonly name = 'KeyError';
  constructor(
    readonly reason: KeyFailure,
    message: string,
    /** Seconds until the key is worth trying again. */
    readonly retryAfter: number | null = null,
  ) {
    super(message);
  }
}

/** Reads a refused request. Null means that the key is fine and the problem is elsewhere. */
export function keyErrorFrom(status: number, body: string, retryAfter: string | null = null): KeyError | null {
  if (status < 400 || status >= 500) return null;
  // Before 401 on purpose: ElevenLabs answers 401 to a valid key without credits or permissions.
  if (/missing_permissions/i.test(body)) return null;
  if (status === 402 || /insufficient_quota|quota_exceeded|exhausted balance|insufficient (balance|credit|funds)/i.test(body)) {
    return new KeyError('exhausted', 'Закончились деньги или квота');
  }
  if (status === 401 || /API_KEY_INVALID|API key (not valid|expired)/i.test(body)) {
    return new KeyError('invalid', 'Провайдер не принимает ключ');
  }
  if (status === 429) {
    const seconds = Number(retryAfter ?? /"retryDelay":\s*"(\d+)/.exec(body)?.[1]);
    return new KeyError('rate-limit', 'Слишком много запросов', seconds > 0 ? seconds : null);
  }
  return null;
}

/** A free request that only answers to a valid key. */
const CHECKS: Record<ProviderId, ((key: string) => [url: string, headers: Record<string, string>]) | null> = {
  fal: (key) => ['https://api.fal.ai/v1/models?limit=1', { authorization: `Key ${key}` }],
  gemini: (key) => ['https://generativelanguage.googleapis.com/v1beta/models?pageSize=1', { 'x-goog-api-key': key }],
  openai: (key) => ['https://api.openai.com/v1/models', { authorization: `Bearer ${key}` }],
  replicate: (key) => ['https://api.replicate.com/v1/account', { authorization: `Bearer ${key}` }],
  elevenlabs: (key) => ['https://api.elevenlabs.io/v1/models', { 'xi-api-key': key }],
  other: null,
};

/** True if the provider accepts the key, false if it cannot be asked. Throws `KeyError` on refusal. */
export async function checkKey(provider: ProviderId, key: string, fetch: Fetch): Promise<boolean> {
  const request = CHECKS[provider]?.(key);
  if (!request) return false;
  const [url, headers] = request;
  // A redirect could carry the key to another host.
  const response = await fetch(url, { headers, redirect: 'manual', signal: AbortSignal.timeout(8_000) });
  const body = await response.text();
  const refused = keyErrorFrom(response.status, body, response.headers.get('retry-after'));
  if (refused) throw refused;
  if (response.ok || /missing_permissions/i.test(body)) return true;
  if (/location is not supported|unsupported_country|geo-restriction/i.test(body)) {
    throw new Error('сервис не работает в этой стране, нужен прокси');
  }
  throw new Error(`провайдер ответил ${response.status}`);
}
