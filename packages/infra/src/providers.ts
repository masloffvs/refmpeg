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
  if (status === 402 || /insufficient_(user_|token_)?quota|quota_exceeded|exhausted balance|insufficient (balance|credit|funds)/i.test(body)) {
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

const BLOCKED = /location is not supported|unsupported_country|geo-restriction/i;

/** What a refusal says, in the words of the provider: their messages name the field that is wrong. */
export function refusalText(status: number, body: string): string {
  if (BLOCKED.test(body)) return 'сервис не работает в этой стране, нужен прокси';
  const text = (value: unknown): string => {
    if (typeof value === 'string') return value;
    if (Array.isArray(value)) return value.map(text).filter(Boolean).join('; ');
    if (typeof value !== 'object' || value === null) return '';
    const { detail, msg, message, error, title, loc } = value as Record<string, unknown>;
    const field = Array.isArray(loc) ? loc.filter((part) => part !== 'body').join('.') : '';
    const said = [detail, msg, message, error, title].map(text).find(Boolean) ?? '';
    return field && said ? `${field}: ${said}` : said;
  };
  try {
    const said = text(JSON.parse(body));
    if (said) return said.slice(0, 600);
  } catch {
    // Not JSON: a gateway page, of no use to anybody.
  }
  return `ответ ${status}`;
}

/** A free request that only answers to a valid key: success, or one of the `accepted` refusals. */
type Check = (key: string) => [url: string, headers: Record<string, string>, accepted?: number[]];
const CHECKS: Record<ProviderId, Check | null> = {
  fal: (key) => ['https://api.fal.ai/v1/models?limit=1', { authorization: `Key ${key}` }],
  gemini: (key) => ['https://generativelanguage.googleapis.com/v1beta/models?pageSize=1', { 'x-goog-api-key': key }],
  openai: (key) => ['https://api.openai.com/v1/models', { authorization: `Bearer ${key}` }],
  replicate: (key) => ['https://api.replicate.com/v1/account', { authorization: `Bearer ${key}` }],
  huggingface: (key) => ['https://huggingface.co/api/whoami-v2', { authorization: `Bearer ${key}` }],
  // There is no cheaper question: a task that does not exist is only looked for with a key that is good.
  apipass: (key) => [
    'https://api.apipass.dev/api/v1/jobs/recordInfo?taskId=remppeg-key-check', { authorization: `Bearer ${key}` }, [400, 404, 422],
  ],
  tooken: (key) => ['https://tooken.club/v1/models', { authorization: `Bearer ${key}` }],
  fishaudio: (key) => ['https://api.fish.audio/apikey/self', { authorization: `Bearer ${key}` }],
  elevenlabs: (key) => ['https://api.elevenlabs.io/v1/models', { 'xi-api-key': key }],
  other: null,
};

/** True if the provider accepts the key, false if it cannot be asked. Throws `KeyError` on refusal. */
export async function checkKey(provider: ProviderId, key: string, fetch: Fetch): Promise<boolean> {
  const request = CHECKS[provider]?.(key);
  if (!request) return false;
  const [url, headers, accepted = []] = request;
  // A redirect could carry the key to another host.
  const response = await fetch(url, { headers, redirect: 'manual', signal: AbortSignal.timeout(8_000) });
  const body = await response.text();
  const refused = keyErrorFrom(response.status, body, response.headers.get('retry-after'));
  if (refused) throw refused;
  if (response.ok || accepted.includes(response.status) || /missing_permissions/i.test(body)) return true;
  throw new Error(BLOCKED.test(body) ? refusalText(response.status, body) : `провайдер ответил ${response.status}`);
}
