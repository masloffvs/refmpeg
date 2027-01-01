import { basename, extname } from 'node:path';
import { KeyError, keyErrorFrom, refusalText, type Fetch } from '@remppeg/infra';
import { NodeError, type MediaFile, type ModelCall } from '@remppeg/node-sdk';
import { MIME } from './artifacts.ts';

export interface Access {
  key: string;
  fetch: Fetch;
}

export type Progress = { state: 'running'; percent: number | null } | { state: 'done'; output: unknown };

/** The model itself said no: asking again about the same request will not change the answer. */
export class ModelError extends NodeError {}

/** What sending gives: the result at once, or the id to ask about it with. */
export type Sent = { id: string } | { answer: unknown };

/** A provider that takes a request, hands out a ticket and is asked about it until it is done. */
export interface QueuedProvider {
  label: string;
  upload(file: MediaFile, access: Access): Promise<string>;
  /** Resolves with the id of the request (its URL at fal). From then on it costs money. */
  submit(call: ModelCall, input: unknown, access: Access): Promise<string>;
  poll(call: ModelCall, id: string, access: Access): Promise<Progress>;
  cancel(call: ModelCall, id: string, access: Access): Promise<unknown>;
}

export const mimeOf = (path: string) => MIME[extname(path).toLowerCase()] ?? 'application/octet-stream';

const minutes = (count: number) => AbortSignal.timeout(count * 60_000);

/** JSON of a successful answer. A refused key is a `KeyError`, so that the next one gets its turn. */
async function answer(label: string, response: Response): Promise<any> {
  await check(label, response);
  try {
    return await response.json();
  } catch {
    throw new Error(`${label} прислал не JSON`);
  }
}

/** Throws if the request was refused. */
export async function check(label: string, response: Response): Promise<void> {
  if (response.ok) return;
  const body = await response.text();
  const refused = keyErrorFrom(response.status, body, response.headers.get('retry-after'));
  if (refused) throw refused;
  const message = `${label}: ${refusalText(response.status, body)}`;
  if (response.status >= 500 || response.status === 408) throw new Error(message);
  throw new ModelError(message);
}

/** A request that costs money must not be repeated blindly when nobody knows whether it arrived. */
export async function pay(
  label: string,
  request: () => Promise<Response>,
  read: (response: Response) => Promise<any> = (response) => answer(label, response),
): Promise<any> {
  try {
    return await read(await request());
  } catch (error) {
    if (error instanceof KeyError || error instanceof NodeError) throw error;
    const reason = error instanceof Error ? error.message : String(error);
    throw new NodeError(
      `${label} не подтвердил запрос (${reason}). Он мог быть принят и оплачен, поэтому сам не повторяю: проверьте расходы и запустите ещё раз`,
    );
  }
}

/** Models print their progress as `37%|███`. */
export const percentIn = (logs: string): number | null => {
  const last = [...logs.matchAll(/(\d{1,3})(?:\.\d+)?%/g)].at(-1)?.[1];
  return last === undefined ? null : Math.min(100, Number(last));
};

export const json = (headers: Record<string, string>, body: unknown): RequestInit => ({
  method: 'POST',
  headers: { ...headers, 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

/** A question to a language model that speaks the chat protocol of OpenAI. */
export async function chatCompletion(
  label: string,
  url: string,
  model: string,
  input: Record<string, unknown>,
  { key, fetch }: Access,
  read?: (response: Response) => Promise<any>,
): Promise<Sent> {
  const { prompt, system, image, $extra, ...settings } = input;
  const content = image === undefined ? prompt : [{ type: 'text', text: prompt }, { type: 'image_url', image_url: { url: image } }];
  const messages = [...(system === undefined ? [] : [{ role: 'system', content: system }]), { role: 'user', content }];
  const { choices } = await pay(
    label,
    () =>
      fetch(url, {
        ...json({ authorization: `Bearer ${key}` }, { model, messages, ...settings, ...($extra as object), stream: false }),
        signal: minutes(10),
        // Bun gives up on a silent connection after five minutes.
        ...({ timeout: false } as object),
      }),
    read,
  );
  const text = choices?.[0]?.message?.content;
  if (typeof text !== 'string' || text === '') {
    throw new NodeError('Модель ничего не ответила. Если задан «Max tokens», увеличьте его');
  }
  return { answer: { text } };
}

/* ── fal.ai ──────────────────────────────────────────────────────────────── */

const falAuth = (key: string) => ({ authorization: `Key ${key}` });
const FAL_QUEUE = 'https://queue.fal.run/';

export const fal: QueuedProvider = {
  label: 'fal.ai',
  async upload(file, { key, fetch }) {
    const type = mimeOf(file.path);
    const { upload_url, file_url } = await answer(
      'fal.ai',
      await fetch('https://rest.fal.ai/storage/upload/initiate?storage_type=fal-cdn-v3', {
        ...json(falAuth(key), { content_type: type, file_name: basename(file.path) }),
        signal: minutes(1),
      }),
    );
    // The address is signed, so the key stays out of this one.
    const put = await fetch(upload_url, {
      method: 'PUT', headers: { 'content-type': type }, body: Bun.file(file.path), signal: minutes(15),
    });
    if (!put.ok) throw new Error(`fal.ai не принял файл: ${put.status}`);
    return file_url;
  },
  async submit({ model }, input, { key, fetch }) {
    const { response_url } = await pay('fal.ai', () =>
      fetch(`${FAL_QUEUE}${model}`, { ...json(falAuth(key), input), signal: minutes(2) }),
    );
    // The key goes to this address on every poll, so it has to be the queue itself.
    if (typeof response_url !== 'string' || !response_url.startsWith(FAL_QUEUE)) {
      throw new NodeError('fal.ai не вернул адрес результата');
    }
    return response_url;
  },
  async poll(_call, url, { key, fetch }) {
    const init = { headers: falAuth(key), signal: minutes(1) };
    const { status, logs } = await answer('fal.ai', await fetch(`${url}/status?logs=1`, init));
    if (status !== 'COMPLETED') {
      const lines = Array.isArray(logs) ? logs.map((line) => String(line?.message ?? '')).join('\n') : '';
      return { state: 'running', percent: percentIn(lines) };
    }
    return { state: 'done', output: await answer('fal.ai', await fetch(url, init)) };
  },
  cancel: (_call, url, { key, fetch }) =>
    fetch(`${url}/cancel`, { method: 'PUT', headers: falAuth(key), signal: minutes(0.2) }),
};

/* ── Replicate ───────────────────────────────────────────────────────────── */

const replicateAuth = (key: string) => ({ authorization: `Bearer ${key}` });
const PREDICTIONS = 'https://api.replicate.com/v1/predictions';

export const replicate: QueuedProvider = {
  label: 'Replicate',
  async upload(file, { key, fetch }) {
    const form = new FormData();
    form.append('content', new File([Bun.file(file.path)], basename(file.path), { type: mimeOf(file.path) }));
    const { urls } = await answer(
      'Replicate',
      await fetch('https://api.replicate.com/v1/files', {
        method: 'POST', headers: replicateAuth(key), body: form, signal: minutes(15),
      }),
    );
    return urls.get;
  },
  async submit({ model, version }, input, { key, fetch }) {
    // Official models run by name, community ones only by version.
    const [url, body] = version
      ? [PREDICTIONS, { version, input }]
      : [`https://api.replicate.com/v1/models/${model}/predictions`, { input }];
    const { id } = await pay('Replicate', () => fetch(url, { ...json(replicateAuth(key), body), signal: minutes(2) }));
    if (typeof id !== 'string') throw new NodeError('Replicate не вернул номер запроса');
    return id;
  },
  async poll(_call, id, { key, fetch }) {
    const { status, output, error, logs } = await answer(
      'Replicate',
      await fetch(`${PREDICTIONS}/${encodeURIComponent(id)}`, { headers: replicateAuth(key), signal: minutes(1) }),
    );
    if (status === 'succeeded') return { state: 'done', output };
    if (status === 'starting' || status === 'processing') return { state: 'running', percent: percentIn(String(logs ?? '')) };
    throw new ModelError(`Replicate: ${error ? String(error).slice(0, 600) : 'запрос отменён на стороне сервиса'}`);
  },
  cancel: (_call, id, { key, fetch }) =>
    fetch(`${PREDICTIONS}/${encodeURIComponent(id)}/cancel`, {
      method: 'POST', headers: replicateAuth(key), signal: minutes(0.2),
    }),
};

/* ── Gemini ──────────────────────────────────────────────────────────────── */

/** Answers in one long request, with the pictures inside. */
export async function runGemini(call: ModelCall, input: Record<string, unknown>, { key, fetch }: Access): Promise<unknown> {
  const { steps } = await pay('Gemini', () =>
    fetch('https://generativelanguage.googleapis.com/v1beta/interactions', {
      ...json({ 'x-goog-api-key': key, 'api-revision': '2026-05-20' }, { model: call.model, ...input }),
      signal: minutes(10),
      // Bun gives up on a silent connection after five minutes.
      ...({ timeout: false } as object),
    }),
  );
  const content = (Array.isArray(steps) ? steps : [])
    .filter((step) => step?.type === 'model_output')
    .flatMap((step) => step.content ?? []);
  return {
    images: content
      .filter((part) => part?.type === 'image' && typeof part.data === 'string')
      .map((part) => `data:${part.mime_type ?? 'image/png'};base64,${part.data}`),
    audio: content
      .filter((part) => part?.type === 'audio' && typeof part.data === 'string')
      .map((part) => `data:${part.mime_type ?? 'audio/wav'};base64,${part.data}`),
    text: content.filter((part) => part?.type === 'text').map((part) => part.text).join('\n').trim(),
  };
}

/** A file as a part of a request, for providers that take no links. */
export const inlineFile = async (file: MediaFile) => ({
  mime_type: mimeOf(file.path),
  data: Buffer.from(await Bun.file(file.path).arrayBuffer()).toString('base64'),
});

/** Gemini takes files inside the request: `{type, image: file}` becomes `{type, mime_type, data}`. */
export const inlineImages = (input: Record<string, unknown>) =>
  Promise.all(
    (input.input as Record<string, unknown>[]).map(async ({ image, ...part }) =>
      image === undefined ? part : { ...part, ...(await inlineFile(image as MediaFile)) },
    ),
  ).then((parts) => ({ ...input, input: parts }));
