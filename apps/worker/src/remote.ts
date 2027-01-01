import { setTimeout as sleep } from 'node:timers/promises';
import { fetchOfAccount, KeyError, NoKeyError, redis, reopenKey, requireProvider, withKey, type Fetch, type JobRow } from '@remppeg/infra';
import {
  NodeError, type MediaFile, type MediaInfo, type MediaKind, type ModelCall, type ProcessingContext,
} from '@remppeg/node-sdk';
import { pollApipass, sendApipass, uploadApipass } from './apipass.ts';
import { MIME } from './artifacts.ts';
import { probe } from './ffmpeg-runner.ts';
import { readSample, runFishAudio } from './fishaudio.ts';
import { pollHuggingFace, sendHuggingFace } from './huggingface.ts';
import {
  fal, inlineFile, inlineImages, ModelError, replicate, runGemini, type Access, type Progress, type QueuedProvider, type Sent,
} from './providers.ts';
import { pollTooken, sendTooken, tookenFiles } from './tooken.ts';

/** A request that has been sent. Kept in Redis, so that a retry does not pay for it again. */
interface Ticket {
  /** Empty while nothing to ask about has come back, and for providers that answer at once. */
  id: string;
  keyId: string;
  jobId: string;
  /** The result of a provider that answers at once, if it is small enough to keep. */
  answer?: unknown;
}

/** How one provider is talked to. */
interface Service {
  label: string;
  prepare(call: ModelCall, access: Access): Promise<any>;
  send(call: ModelCall, input: any, access: Access): Promise<Sent>;
  poll(call: ModelCall, id: string, access: Access): Promise<Progress>;
  cancel(call: ModelCall, id: string, access: Access): Promise<unknown>;
  /** For a provider that gives its results back only to the key that asked for them. */
  files?(access: Access): Fetch;
}

const REMEMBER = 24 * 3600;
/** Longer than any model runs. */
const PATIENCE = 2 * 3600_000;
/** A provider may be unreachable for a while without the paid request being lost. */
const OUTAGE = 5 * 60_000;
/** A key over its rate limit is worth waiting for; one without money is not. */
const RATE_LIMIT_WAIT = 2 * 60_000;
const KEPT_ANSWER = 200_000;

const isFile = (value: unknown): value is MediaFile =>
  typeof value === 'object' && value !== null && 'path' in value && 'hash' in value && 'info' in value;

/** Replaces every `MediaFile` inside a request body. */
async function replaceFiles(value: unknown, replace: (file: MediaFile) => Promise<unknown>): Promise<any> {
  if (isFile(value)) return replace(value);
  if (Array.isArray(value)) return Promise.all(value.map((item) => replaceFiles(item, replace)));
  if (typeof value !== 'object' || value === null) return value;
  const entries = Object.entries(value).map(async ([key, inner]) => [key, await replaceFiles(inner, replace)]);
  return Object.fromEntries(await Promise.all(entries));
}

/** What the file really is, whatever the schema promised. */
export function kindsOf(info: MediaInfo): MediaKind[] {
  if (!info.hasVideo) return info.hasAudio ? ['audio'] : [];
  if (/_pipe|image2/.test(info.format)) return ['image'];
  if (info.format === 'gif') return ['video', 'image'];
  return info.hasAudio ? ['video', 'audio'] : ['video'];
}
const KIND_NAME: Record<MediaKind, string> = { video: 'видео', audio: 'звук', image: 'картинку' };

const EXTENSION = Object.fromEntries(Object.entries(MIME).map(([extension, type]) => [type, extension]));
const extensionOf = (type: string, url: string) =>
  EXTENSION[type.split(';')[0]!.trim().replace('audio/x-wav', 'audio/wav').replace('audio/mp3', 'audio/mpeg')] ??
  /\.[a-z0-9]{2,5}$/i.exec(url.startsWith('data:') ? '' : (URL.parse(url)?.pathname ?? ''))?.[0].toLowerCase() ??
  '.bin';

const queued = (provider: QueuedProvider): Service => ({
  label: provider.label,
  prepare: (call, access) => replaceFiles(call.input, (file) => provider.upload(file, access)),
  send: async (call, input, access) => ({ id: await provider.submit(call, input, access) }),
  poll: (call, id, access) => provider.poll(call, id, access),
  cancel: (call, id, access) => provider.cancel(call, id, access),
});

const SERVICES: Record<ModelCall['provider'], Service> = {
  fal: queued(fal),
  replicate: queued(replicate),
  huggingface: {
    label: 'Hugging Face',
    // Files travel inside the request.
    prepare: (call) =>
      replaceFiles(call.input, async (file) => {
        const { mime_type, data } = await inlineFile(file);
        return `data:${mime_type};base64,${data}`;
      }),
    send: sendHuggingFace,
    poll: (call, id, access) => pollHuggingFace(call.version!, id, access),
    // The router has no way to stop what it has passed on.
    cancel: async () => {},
  },
  apipass: {
    label: 'ApiPass',
    prepare: (call, access) => replaceFiles(call.input, (file) => uploadApipass(file, access)),
    send: sendApipass,
    poll: (call, id, access) => pollApipass(call.version!, id, access),
    // Their API has no way to stop a task.
    cancel: async () => {},
  },
  tooken: {
    label: 'Tooken',
    // A frame of a video goes as a part of a form, a picture for a language model inside the request.
    prepare: async (call) =>
      call.version === 'text-to-text'
        ? replaceFiles(call.input, async (file) => {
            const { mime_type, data } = await inlineFile(file);
            return `data:${mime_type};base64,${data}`;
          })
        : call.input,
    send: sendTooken,
    poll: (_call, id, access) => pollTooken(id, access),
    // Their API has no way to stop a task.
    cancel: async () => {},
    files: tookenFiles,
  },
  fishaudio: {
    label: 'Fish Audio',
    // A recording goes as a part of a form; voice samples go as bytes inside the request.
    prepare: async (call) => ('audio' in call.input ? call.input : replaceFiles(call.input, readSample)),
    send: async (call, input, access) => ({ answer: await runFishAudio(call, input, access) }),
    poll: async () => ({ state: 'running', percent: null }),
    cancel: async () => {},
  },
  gemini: {
    label: 'Gemini',
    prepare: (call) => inlineImages(call.input),
    send: async (call, input, access) => ({ answer: await runGemini(call, input, access) }),
    poll: async () => ({ state: 'running', percent: null }),
    cancel: async () => {},
  },
};

interface Options {
  job: Pick<JobRow, 'id' | 'force'>;
  inputHash: string;
  signal: AbortSignal;
  tempFile(extension: string): string;
  report(percent: number): void;
}

export interface RemoteCalls extends Pick<ProcessingContext, 'callModel' | 'download'> {
  /** The result is stored: the next run of the same node is a new request. */
  forget(): Promise<unknown>;
}

export function remoteCalls({ job, inputHash, signal, tempFile, report }: Options): RemoteCalls {
  // By hash, not by job: a run that failed after the payment is finished by the next one.
  const memory = `remppeg:request:${inputHash}`;
  let fetchFile: Fetch | null = null;

  /** Waits out a rate limit instead of failing a batch because of it. */
  async function patiently<T>(accountId: string, call: (access: Access & { keyId: string }) => Promise<T>): Promise<T> {
    const deadline = Date.now() + 5 * RATE_LIMIT_WAIT;
    for (;;) {
      try {
        return await withKey(accountId, call);
      } catch (error) {
        const wait = error instanceof NoKeyError && error.retryAt ? error.retryAt.getTime() - Date.now() : Infinity;
        if (wait > RATE_LIMIT_WAIT || Date.now() > deadline) throw error;
        await sleep(Math.max(500, wait + Math.random() * 1000), undefined, { signal });
      }
    }
  }

  async function follow(provider: Service, call: ModelCall, ticket: Ticket, access: Access): Promise<unknown> {
    const started = Date.now();
    let reached = started;
    for (;;) {
      signal.throwIfAborted();
      try {
        const progress = await provider.poll(call, ticket.id, access);
        if (progress.state === 'done') return progress.output;
        reached = Date.now();
        // The last few percent are the download.
        if (progress.percent !== null) report(progress.percent * 0.95);
      } catch (error) {
        if (error instanceof ModelError) {
          await redis.del(memory);
          throw error;
        }
        // Everything else is about the connection or the key; the request itself goes on.
        if (Date.now() - reached > OUTAGE) throw error;
      }
      if (Date.now() - started > PATIENCE) throw new NodeError(`${provider.label} не закончил за два часа`);
      const age = Date.now() - started;
      await sleep(age < 10_000 ? 1000 : age < 60_000 ? 2000 : 5000, undefined, { signal });
    }
  }

  async function recall(): Promise<Ticket | null> {
    const saved = await redis.get(memory);
    const ticket = saved ? (JSON.parse(saved) as Ticket) : null;
    // "Render again" wants a new result, unless it is this very job coming back after a crash.
    return ticket && job.force && ticket.jobId !== job.id ? null : ticket;
  }

  const remember = (ticket: Ticket) => redis.set(memory, JSON.stringify(ticket), 'EX', REMEMBER);

  async function send(service: Service, call: ModelCall): Promise<Sent & { keyId: string }> {
    return patiently(call.accountId, async (access) => {
      fetchFile = access.fetch;
      const input = await service.prepare(call, access);
      signal.throwIfAborted();
      // Written down before the request leaves: a worker that dies now must not send it again.
      const mine = { id: '', keyId: access.keyId, jobId: job.id };
      await remember(mine);
      try {
        const sent = await service.send(call, input, access);
        if ('id' in sent) await remember({ ...mine, id: sent.id });
        else if (JSON.stringify(sent.answer).length < KEPT_ANSWER) await remember({ ...mine, answer: sent.answer });
        return { ...sent, keyId: access.keyId };
      } catch (error) {
        // A key that was turned down has not paid for anything.
        if (error instanceof KeyError) await redis.del(memory);
        throw error;
      }
    });
  }

  return {
    async callModel(call) {
      const service = SERVICES[call.provider];
      await requireProvider(call.accountId, call.provider);
      let ticket = await recall();
      if (ticket && !ticket.id) {
        if (ticket.jobId === job.id) {
          if (ticket.answer === undefined) {
            throw new NodeError(`Сбой после отправки запроса в ${service.label}. Он мог быть оплачен, поэтому сам не повторяю: запустите ещё раз`);
          }
          fetchFile = await fetchOfAccount(call.accountId);
          return ticket.answer;
        }
        ticket = null;
      }
      if (!ticket) {
        const sent = await send(service, call);
        if ('answer' in sent) return sent.answer;
        ticket = { id: sent.id, keyId: sent.keyId, jobId: job.id };
      }

      const { id, keyId } = ticket;
      const access = await reopenKey(keyId).catch(async (error) => {
        // The key is deleted, so the result is out of reach: the next run has to ask anew.
        if (error instanceof NodeError) await redis.del(memory);
        throw error;
      });
      fetchFile = service.files?.(access) ?? access.fetch;
      try {
        return await follow(service, call, { ...ticket, id }, access);
      } catch (error) {
        if (signal.aborted) {
          await redis.del(memory);
          await service.cancel(call, id, access).catch(() => {});
        }
        throw error;
      }
    },

    async download(url, kind) {
      const inline = url.startsWith('data:');
      if (!inline && !url.startsWith('https://')) throw new NodeError(`Модель вернула не ссылку на файл: ${url.slice(0, 200)}`);
      const response = await (inline ? fetch(url) : fetchFile!(url, { signal }));
      if (!response.ok) throw new Error(`Файл модели не скачался: ${response.status}`);
      const path = tempFile(extensionOf(response.headers.get('content-type') ?? '', url));
      await Bun.write(path, response).catch((error) => {
        if (signal.aborted) throw error;
        // Running the node again fetches the same result, without paying for it twice.
        throw new Error(`Файл модели не скачался целиком: связь обрывается. Задайте аккаунту прокси и запустите ещё раз\n${url.slice(0, 300)}`);
      });

      // A result that cannot be used is paid for all the same, so the message keeps the way to it.
      const where = inline ? '' : `\n${url}`;
      const info = await probe(path, { signal, untrusted: true }).catch((error) => {
        if (signal.aborted) throw error;
        throw new NodeError(`Модель вернула файл, который не похож на ${KIND_NAME[kind]}${where}`);
      });
      const kinds = kindsOf(info);
      if (kinds.includes(kind)) return path;
      const actual = kinds[0] ? KIND_NAME[kinds[0]] : 'пустой файл';
      throw new NodeError(`Модель вернула ${actual}, а не ${KIND_NAME[kind]}${where}`);
    },

    forget: () => redis.del(memory),
  };
}
