/**
 * The router of Hugging Face passes a request on to the provider of the model, in that provider's own
 * format, and takes the Hugging Face token. Formats follow `@huggingface/inference`.
 */
import { NodeError, type ModelCall } from '@remppeg/node-sdk';
import { hubMappings, isChatTask, pickProvider, type HubMapping } from '@remppeg/nodes';
import {
  check, json, ModelError, pay, percentIn, type Access, type Progress, type Sent,
} from './providers.ts';

const ROUTER = 'https://router.huggingface.co';
const LABEL = 'Hugging Face';
const auth = (key: string) => ({ authorization: `Bearer ${key}` });
const soon = (minutes: number) => AbortSignal.timeout(minutes * 60_000);

type Input = Record<string, unknown>;
type Answer = Record<string, unknown>;

/** `data:audio/mpeg;base64,…` → its two halves. */
function split(dataUrl: unknown): { type: string; data: string } {
  const match = /^data:([^;,]+);base64,(.*)$/s.exec(String(dataUrl));
  if (!match) throw new NodeError('Не удалось прочитать входной файл');
  return { type: match[1]!, data: match[2]! };
}

/** fal reads the extension off the declared type and knows only some of the names. */
const forFal = (dataUrl: unknown) =>
  dataUrl === undefined ? undefined : String(dataUrl).replace(/^data:audio\/wav/, 'data:audio/x-wav').replace(/^data:audio\/webm/, 'data:video/webm');

const urlOf = (value: unknown): string | undefined => {
  const first = Array.isArray(value) ? value[0] : value;
  const url = typeof first === 'object' && first !== null ? (first as { url?: unknown }).url : first;
  return typeof url === 'string' ? url : undefined;
};

/** Puts the file a provider made where the node of this task looks for it. */
function result(task: string, raw: any): Answer {
  if (task === 'automatic-speech-recognition') {
    const said = typeof raw === 'string' ? raw : (raw?.text ?? raw?.transcription ?? raw?.translation ?? raw?.output);
    const text = Array.isArray(said) ? said.join('') : said;
    if (typeof text !== 'string') throw new NodeError(`Модель не вернула текст: ${JSON.stringify(raw)?.slice(0, 300)}`);
    const chunks = raw?.chunks ?? raw?.segments;
    return { text, ...(Array.isArray(chunks) && chunks.length > 0 ? { chunks } : {}) };
  }
  const kind = task.endsWith('video') ? 'video' : task.endsWith('image') ? 'image' : 'audio';
  const url = urlOf(raw?.images ?? raw?.image ?? raw?.video ?? raw?.audio ?? raw?.audio_file ?? raw?.outputs ?? raw?.output ?? raw);
  if (!url) throw new NodeError(`Модель не вернула файл: ${JSON.stringify(raw)?.slice(0, 300)}`);
  return { [kind]: url };
}

interface Parts {
  task: string;
  mapping: HubMapping;
  model: string;
  /** Settings of the node, without the files and the main text. */
  settings: Input;
  input: Input;
}

/** Weights of a LoRA live on the Hub, and the provider has to be told where. */
const loraUrl = ({ mapping, model }: Parts) =>
  mapping.adapter === 'lora' && mapping.adapterWeightsPath
    ? `https://huggingface.co/${model}/resolve/main/${mapping.adapterWeightsPath}`
    : null;

/* ── One sender per provider ─────────────────────────────────────────────── */

async function viaFal(parts: Parts, { key, fetch }: Access): Promise<Sent> {
  const { task, mapping, input, settings } = parts;
  const { width, height, ...rest } = settings;
  const lora = loraUrl(parts);
  const image = input.image;
  const body = {
    ...rest,
    ...(width && height ? { image_size: { width, height } } : {}),
    ...(input.prompt === undefined ? {} : { prompt: input.prompt }),
    ...(input.text === undefined ? {} : { text: input.text }),
    // Some endpoints take one picture, some a list.
    ...(image === undefined ? {} : { image_url: image, image_urls: [image] }),
    ...(input.audio === undefined ? {} : { audio_url: forFal(input.audio) }),
    ...(lora ? { loras: [{ path: lora, scale: 1 }] } : {}),
    ...(input.extra as object),
  };
  const url = `${ROUTER}/fal-ai/${mapping.providerId}`;
  // Speech is answered at once, the rest is queued.
  if (task === 'text-to-speech' || task === 'automatic-speech-recognition') {
    const raw = await pay(LABEL, () => fetch(url, { ...json(auth(key), body), signal: soon(10) }));
    return { answer: result(task, raw) };
  }
  const { response_url } = await pay(LABEL, () =>
    fetch(`${url}?_subdomain=queue`, { ...json(auth(key), body), signal: soon(2) }),
  );
  const path = URL.parse(String(response_url))?.pathname;
  if (!path?.includes('/requests/')) throw new NodeError('Hugging Face не вернул адрес результата');
  return { id: `${ROUTER}/fal-ai${path}` };
}

async function viaWavespeed(parts: Parts, { key, fetch }: Access): Promise<Sent> {
  const { mapping, model, input, settings } = parts;
  const picture = input.image === undefined ? undefined : split(input.image).data;
  const body = {
    ...settings,
    ...(input.prompt === undefined ? {} : { prompt: input.prompt }),
    ...(picture ? { image: picture, images: [picture] } : {}),
    ...(mapping.adapter === 'lora' ? { loras: [{ path: model, scale: 1 }] } : {}),
    ...(input.extra as object),
  };
  const { data } = await pay(LABEL, () =>
    fetch(`${ROUTER}/wavespeed/api/v3/${mapping.providerId}`, { ...json(auth(key), body), signal: soon(2) }),
  );
  const path = URL.parse(String(data?.urls?.get))?.pathname;
  if (!path) throw new NodeError('Hugging Face не вернул адрес результата');
  return { id: `${ROUTER}/wavespeed${path}` };
}

async function viaReplicate(parts: Parts, { key, fetch }: Access): Promise<Sent> {
  const { task, mapping, input, settings } = parts;
  const [name, version] = mapping.providerId.split(':');
  const lora = loraUrl(parts);
  const image = input.image;
  const fields = {
    ...settings,
    ...(input.prompt === undefined ? {} : { prompt: input.prompt }),
    ...(input.text === undefined ? {} : { text: input.text }),
    // Models name the picture differently and ignore the names they do not know.
    ...(image === undefined ? {} : { image, images: [image], input_image: image, input_images: [image] }),
    ...(input.audio === undefined ? {} : { audio: input.audio }),
    ...(lora ? { lora_weights: `https://huggingface.co/${parts.model}` } : {}),
    ...(input.extra as object),
  };
  const [url, body] = version
    ? [`${ROUTER}/replicate/v1/predictions`, { version, input: fields }]
    : [`${ROUTER}/replicate/v1/models/${name}/predictions`, { input: fields }];
  const prediction = await pay(LABEL, () =>
    fetch(url, { ...json({ ...auth(key), prefer: 'wait' }, body), signal: soon(3) }),
  );
  if (prediction.status === 'failed') throw new ModelError(`${LABEL}: ${String(prediction.error).slice(0, 600)}`);
  if (prediction.output) return { answer: result(task, prediction.output) };
  if (typeof prediction.id !== 'string') throw new NodeError('Hugging Face не вернул номер запроса');
  return { id: `${ROUTER}/replicate/v1/predictions/${encodeURIComponent(prediction.id)}` };
}

/** Their own machines answer in one request: a file comes as the body of the answer. */
async function viaInference(parts: Parts, { key, fetch }: Access): Promise<Sent> {
  const { task, mapping, input, settings } = parts;
  const url = `${ROUTER}/hf-inference/models/${mapping.providerId}`;
  const parameters = { ...settings, ...(input.extra as object) };
  let request: RequestInit;
  if (task === 'automatic-speech-recognition') {
    const { type, data } = split(input.audio);
    request = { method: 'POST', headers: { ...auth(key), 'content-type': type }, body: Buffer.from(data, 'base64') };
  } else if (task === 'image-to-image') {
    const prompt = input.prompt === undefined ? {} : { prompt: input.prompt };
    request = json(auth(key), { inputs: split(input.image).data, parameters: { ...parameters, ...prompt } });
  } else {
    request = json(auth(key), { inputs: input.prompt ?? input.text, parameters });
  }
  const answer = await pay(
    LABEL,
    () => fetch(url, { ...request, signal: soon(10), ...({ timeout: false } as object) }),
    async (response) => {
      await check(LABEL, response);
      const type = response.headers.get('content-type') ?? '';
      if (type.includes('json')) return response.json();
      return `data:${type};base64,${Buffer.from(await response.arrayBuffer()).toString('base64')}`;
    },
  );
  if (task === 'translation') return { answer: { text: String(answer?.[0]?.translation_text ?? '') } };
  if (task === 'summarization') return { answer: { text: String(answer?.[0]?.summary_text ?? '') } };
  const picture = answer?.data?.[0]?.b64_json;
  return { answer: result(task, picture ? `data:image/jpeg;base64,${picture}` : answer) };
}

async function viaChat({ model, input, settings }: Parts, { key, fetch }: Access): Promise<Sent> {
  const content =
    input.image === undefined
      ? input.prompt
      : [{ type: 'text', text: input.prompt }, { type: 'image_url', image_url: { url: input.image } }];
  const messages = [
    ...(input.system === undefined ? [] : [{ role: 'system', content: input.system }]),
    { role: 'user', content },
  ];
  const { choices } = await pay(LABEL, () =>
    fetch(`${ROUTER}/v1/chat/completions`, {
      ...json(auth(key), { model, messages, ...settings, ...(input.extra as object) }),
      signal: soon(10),
      ...({ timeout: false } as object),
    }),
  );
  const text = choices?.[0]?.message?.content;
  if (typeof text !== 'string' || text === '') {
    throw new NodeError('Модель ничего не ответила. Если задан «Max tokens», увеличьте его');
  }
  return { answer: { text } };
}

const SENDERS = { 'fal-ai': viaFal, wavespeed: viaWavespeed, replicate: viaReplicate, 'hf-inference': viaInference };

/** Who runs the model is asked every time: providers come and go. The question is free and keyless. */
export async function sendHuggingFace(call: ModelCall, input: Input, access: Access): Promise<Sent> {
  const task = call.version!;
  const { prompt, text, system, image, audio, extra, ...settings } = input;
  const parts = { task, model: call.model, settings, input: { prompt, text, system, image, audio, extra: extra ?? {} } };
  if (isChatTask(task)) return viaChat({ ...parts, mapping: null as never }, access);

  const response = await access.fetch(
    `https://huggingface.co/api/models/${call.model}?expand[]=inferenceProviderMapping`,
    { signal: soon(1) },
  );
  if (!response.ok) throw new Error(`Hugging Face не ответил, кто запускает модель: ${response.status}`);
  const mapping = pickProvider(hubMappings((await response.json() as any).inferenceProviderMapping), task);
  if (!mapping) throw new NodeError('Сейчас эту модель не запускает ни один провайдер Hugging Face');
  return SENDERS[mapping.provider as keyof typeof SENDERS]({ ...parts, mapping }, access);
}

/** The address of a queued request tells whose queue it is. */
export async function pollHuggingFace(task: string, url: string, { key, fetch }: Access): Promise<Progress> {
  const get = async (address: string) => {
    const response = await fetch(address, { headers: auth(key), signal: soon(1) });
    await check(LABEL, response);
    return response.json() as Promise<any>;
  };
  if (url.startsWith(`${ROUTER}/fal-ai/`)) {
    const { status, logs } = await get(`${url}/status?_subdomain=queue&logs=1`);
    if (status !== 'COMPLETED') {
      const lines = Array.isArray(logs) ? logs.map((line) => String(line?.message ?? '')).join('\n') : '';
      return { state: 'running', percent: percentIn(lines) };
    }
    return { state: 'done', output: result(task, await get(`${url}?_subdomain=queue`)) };
  }
  if (url.startsWith(`${ROUTER}/wavespeed/`)) {
    const { data } = await get(url);
    if (data?.status === 'failed') throw new ModelError(`${LABEL}: ${String(data.error).slice(0, 600)}`);
    if (data?.status !== 'completed') return { state: 'running', percent: null };
    return { state: 'done', output: result(task, data.outputs) };
  }
  const prediction = await get(url);
  if (prediction.status === 'starting' || prediction.status === 'processing') {
    return { state: 'running', percent: percentIn(String(prediction.logs ?? '')) };
  }
  if (prediction.status !== 'succeeded') throw new ModelError(`${LABEL}: ${String(prediction.error).slice(0, 600)}`);
  return { state: 'done', output: result(task, prediction.output) };
}
