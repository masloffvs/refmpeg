import { basename } from 'node:path';
import type { MediaFile, ModelCall } from '@remppeg/node-sdk';
import { pack } from 'msgpackr';
import { check, json, mimeOf, pay, type Access } from './providers.ts';

const API = 'https://api.fish.audio/v1';
/** Speech arrives as it is made, so this much silence means the connection was cut. */
const SILENCE = 60_000;

/** The body of an answer, giving up when nothing more comes instead of waiting out the whole request. */
async function bytesOf(response: Response): Promise<Buffer> {
  const reader = response.body!.getReader();
  const chunks: Uint8Array[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    for (;;) {
      const { done, value } = await Promise.race([
        reader.read(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('silence')), SILENCE);
        }),
      ]);
      clearTimeout(timer);
      if (done) return Buffer.concat(chunks);
      chunks.push(value);
    }
  } catch {
    void reader.cancel().catch(() => {});
    throw new Error('связь оборвалась на середине ответа, задайте аккаунту прокси');
  } finally {
    clearTimeout(timer);
  }
}

const auth = (key: string, model: string) => ({ authorization: `Bearer ${key}`, model });

/** Speech from text, or text from a recording: told apart by what was put in. */
export async function runFishAudio(call: ModelCall, input: any, { key, fetch }: Access): Promise<unknown> {
  // Bun gives up on a silent connection after five minutes, a long recording may take more.
  const wait = { signal: AbortSignal.timeout(10 * 60_000), ...({ timeout: false } as object) };

  if (typeof input.text === 'string') {
    // Voice samples are raw bytes, which only MessagePack can carry.
    const request = input.references
      ? { method: 'POST', headers: { ...auth(key, call.model), 'content-type': 'application/msgpack' }, body: pack(input) }
      : json(auth(key, call.model), input);
    return pay(
      'Fish Audio',
      () => fetch(`${API}/tts`, { ...request, ...wait }),
      async (response) => {
        await check('Fish Audio', response);
        const audio = await bytesOf(response);
        if (audio.length === 0) throw new Error('пришёл пустой ответ');
        return { audio: `data:audio/mpeg;base64,${audio.toString('base64')}` };
      },
    );
  }

  const { audio, ...fields } = input as { audio: MediaFile } & Record<string, unknown>;
  const form = new FormData();
  form.append('audio', new File([Bun.file(audio.path)], basename(audio.path), { type: mimeOf(audio.path) }));
  for (const [name, value] of Object.entries(fields)) form.append(name, String(value));
  // Without them the text comes back clean: no speaker marks and no [laughter].
  form.append('diarize', 'false');
  form.append('tag_audio_events', 'false');
  return pay(
    'Fish Audio',
    () => fetch(`${API}/asr`, { method: 'POST', headers: auth(key, call.model), body: form, ...wait }),
    async (response) => {
      await check('Fish Audio', response);
      const { text } = JSON.parse((await bytesOf(response)).toString());
      return { text: String(text ?? '').trim() };
    },
  );
}

/** The voice samples of a speech request, read into it. */
export const readSample = async (file: MediaFile) => Buffer.from(await Bun.file(file.path).arrayBuffer());
