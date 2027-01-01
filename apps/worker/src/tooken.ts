/**
 * Tooken speaks like OpenAI: a language model is a chat, a video is a task that is created, asked about
 * and then downloaded with the same key. Nothing is uploaded beforehand.
 */
import { basename } from 'node:path';
import type { Fetch } from '@remppeg/infra';
import { NodeError, type MediaFile, type ModelCall } from '@remppeg/node-sdk';
import {
  chatCompletion, check, json, mimeOf, ModelError, pay, type Access, type Progress, type Sent,
} from './providers.ts';

const LABEL = 'Tooken';
const API = 'https://tooken.club/v1';
const auth = (key: string) => ({ authorization: `Bearer ${key}` });
const soon = (minutes: number) => AbortSignal.timeout(minutes * 60_000);

type Input = Record<string, unknown>;

/** JSON for a video from words alone, a form when a picture starts it. */
function videoRequest(model: string, { image, ...fields }: Input, key: string): RequestInit {
  if (image === undefined) return json(auth(key), { model, ...fields });
  const { path } = image as MediaFile;
  const form = new FormData();
  for (const [name, value] of Object.entries({ model, ...fields })) form.append(name, String(value));
  form.append('image', new File([Bun.file(path)], basename(path), { type: mimeOf(path) }));
  return { method: 'POST', headers: auth(key), body: form };
}

export async function sendTooken(call: ModelCall, input: Input, access: Access): Promise<Sent> {
  if (call.version === 'text-to-text') return chatCompletion(LABEL, `${API}/chat/completions`, call.model, input, access);
  const request = videoRequest(call.model, input, access.key);
  const { id } = await pay(LABEL, () => access.fetch(`${API}/videos`, { ...request, signal: soon(5) }));
  if (typeof id !== 'string') throw new NodeError('Tooken не вернул номер задачи');
  return { id };
}

const videoAt = (id: string) => `${API}/videos/${encodeURIComponent(id)}`;

export async function pollTooken(id: string, { key, fetch }: Access): Promise<Progress> {
  const response = await fetch(videoAt(id), { headers: auth(key), signal: soon(1) });
  // A task that was just created may not be found yet, so this is not the model saying no.
  if (response.status === 404) throw new Error(`${LABEL} пока не находит задачу`);
  await check(LABEL, response);
  const body: any = await response.json();
  if (body?.status === 'completed') return { state: 'done', output: { video: `${videoAt(id)}/content` } };
  if (body?.status === 'failed') {
    const reason = body.error?.message ?? body.error ?? 'задача не выполнена';
    throw new ModelError(`${LABEL}: ${String(reason).slice(0, 600)}`);
  }
  if (typeof body?.status !== 'string') throw new Error(`${LABEL} прислал ответ без состояния задачи`);
  const percent = Number(body.progress);
  return { state: 'running', percent: percent > 0 && percent <= 100 ? percent : null };
}

/** Gets a finished video: its address at Tooken answers only to the key of the task. */
export const tookenFiles = ({ key, fetch }: Access): Fetch => async (url, init) => {
  if (!String(url).startsWith(`${API}/videos/`)) return fetch(url, init);
  const response = await fetch(url, { ...init, headers: auth(key), redirect: 'manual' });
  const moved = response.headers.get('location');
  // Wherever the file really lies, the key does not go there.
  return moved && response.status >= 300 && response.status < 400 ? fetch(new URL(moved, url), init) : response;
};
