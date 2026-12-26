/**
 * ApiPass: files go to their storage and travel as links, a model is a task that is created and then
 * asked about, and the language models speak the chat protocol.
 */
import { extname } from 'node:path';
import { keyErrorFrom, refusalText } from '@remppeg/infra';
import { NodeError, type MediaFile, type ModelCall } from '@remppeg/node-sdk';
import { apipassResult, isApipassChat } from '@remppeg/nodes';
import {
  check, json, mimeOf, ModelError, pay, type Access, type Progress, type Sent,
} from './providers.ts';

const LABEL = 'ApiPass';
const API = 'https://api.apipass.dev';
const auth = (key: string) => ({ authorization: `Bearer ${key}` });
const soon = (minutes: number) => AbortSignal.timeout(minutes * 60_000);

type Input = Record<string, unknown>;

/** Their answers carry a `code` of their own, which may say no while the HTTP status says yes. */
async function unwrap(response: Response): Promise<any> {
  await check(LABEL, response);
  const body: any = await response.json();
  if (body?.code === undefined || body.code === 200) return body;
  const said = JSON.stringify(body);
  const refused = keyErrorFrom(body.code, said);
  if (refused) throw refused;
  const message = `${LABEL}: ${refusalText(body.code, said)}`;
  if (body.code >= 500) throw new Error(message);
  throw new ModelError(message);
}

export async function uploadApipass(file: MediaFile, { key, fetch }: Access): Promise<string> {
  const type = mimeOf(file.path);
  // The address of a stored file follows from its name, so the name must not be guessable.
  const name = `remppeg/${crypto.randomUUID()}${extname(file.path).toLowerCase()}`;
  const { data } = await unwrap(
    await fetch('https://apipass.dev/api/presigned-url', {
      ...json(auth(key), { fileName: name, fileType: type, fileSizeBytes: Bun.file(file.path).size }),
      signal: soon(1),
    }),
  );
  const address = typeof data === 'string' ? data : data?.uploadUrl;
  if (typeof address !== 'string') throw new NodeError('ApiPass не дал адрес для загрузки файла');
  // The address is signed, so the key stays out of this one.
  const put = await fetch(address, {
    method: 'PUT', headers: { 'content-type': type }, body: Bun.file(file.path), signal: soon(15),
  });
  if (!put.ok) throw new Error(`ApiPass не принял файл: ${put.status}`);
  return `https://cdn.apipass.dev/${name}`;
}

async function chat(model: string, input: Input, { key, fetch }: Access): Promise<Sent> {
  const { prompt, system, image, $extra, ...settings } = input;
  const content = image === undefined ? prompt : [{ type: 'text', text: prompt }, { type: 'image_url', image_url: { url: image } }];
  const messages = [...(system === undefined ? [] : [{ role: 'system', content: system }]), { role: 'user', content }];
  const { choices } = await pay(
    LABEL,
    () =>
      fetch(`${API}/v1/chat/completions`, {
        ...json(auth(key), { model, messages, ...settings, ...($extra as object), stream: false }),
        signal: soon(10),
        // Bun gives up on a silent connection after five minutes.
        ...({ timeout: false } as object),
      }),
    unwrap,
  );
  const text = choices?.[0]?.message?.content;
  if (typeof text !== 'string' || text === '') {
    throw new NodeError('Модель ничего не ответила. Если задан «Max tokens», увеличьте его');
  }
  return { answer: { text } };
}

export async function sendApipass(call: ModelCall, input: Input, access: Access): Promise<Sent> {
  if (isApipassChat(call.version!)) return chat(call.model, input, access);
  const { $channel = 'auto', $extra, ...fields } = input;
  const body = { model: call.model, channel: $channel, input: { ...fields, ...($extra as object) } };
  const { data } = await pay(
    LABEL,
    () => access.fetch(`${API}/api/v1/jobs/createTask`, { ...json(auth(access.key), body), signal: soon(2) }),
    unwrap,
  );
  if (typeof data?.taskId !== 'string') throw new NodeError('ApiPass не вернул номер задачи');
  return { id: data.taskId };
}

export async function pollApipass(task: string, id: string, { key, fetch }: Access): Promise<Progress> {
  const response = await fetch(`${API}/api/v1/jobs/recordInfo?taskId=${encodeURIComponent(id)}`, {
    headers: auth(key), signal: soon(1),
  });
  // A task that was just created may not be found yet, so this is not the model saying no.
  if (response.status === 404) throw new Error(`${LABEL} пока не находит задачу`);
  await check(LABEL, response);
  const body: any = await response.json();
  const data = body?.data;
  if (data?.state === 'fail' || data?.state === 'failed') {
    throw new ModelError(`${LABEL}: ${String(data.failMsg || data.failCode || 'задача не выполнена').slice(0, 600)}`);
  }
  if (data?.state === 'success') {
    const result = data.resultJson ?? (data.resultObject ? { resultObject: data.resultObject } : data.result);
    return { state: 'done', output: { ...apipassResult(result, task), task_id: id } };
  }
  if (typeof data?.state !== 'string') throw new Error(`${LABEL}: ${refusalText(Number(body?.code) || response.status, JSON.stringify(body))}`);
  const percent = Number(data.progress);
  return { state: 'running', percent: percent > 0 && percent <= 100 ? percent : null };
}
