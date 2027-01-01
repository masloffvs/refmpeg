/**
 * Tooken resells video and language models behind an OpenAI-like API. Its catalogue says which address
 * runs a model, what a second or a million of tokens costs, which lengths a video may have and whether
 * a picture may start it.
 */
import { CHAT_FIELDS } from './apipass.ts';
import { modelType, type ModelField, type ModelManifest } from './manifest.ts';

/** One way Tooken has of running a model: they differ in price and in what they can do. */
interface TookenRoute {
  media?: { unit?: string; price?: number; seconds?: number[]; first_frame?: boolean };
  /** Dollars for a million tokens: input, output, cached input. */
  rates?: number[];
  capabilities?: { endpoints?: string[]; vision?: boolean };
}

/** An entry of `GET /api/club/catalog`. */
export interface TookenInfo {
  id: string;
  display_name?: string;
  vendor?: string;
  api_disabled?: boolean;
  providers?: TookenRoute[];
}

export type TookenTask = 'video' | 'chat';

const ENDPOINTS: Record<TookenTask, string> = { video: '/v1/videos', chat: '/v1/chat/completions' };

/** The routes of a model that go through the address this program speaks to. */
const routesOf = (info: TookenInfo, task: TookenTask) =>
  (info.providers ?? []).filter((route) => route.capabilities?.endpoints?.includes(ENDPOINTS[task]));

/** Video or text. Null for what the editor does not run: speech and pictures. */
export function tookenTask(info: TookenInfo): TookenTask | null {
  if (info.api_disabled) return null;
  return (['video', 'chat'] as const).find((task) => routesOf(info, task).length > 0) ?? null;
}

const dollars = (value: number) => `$${Number(value.toPrecision(3))}`;

/** What the model costs on its cheapest route, as the catalogue says it now. */
export function tookenPrice(info: TookenInfo): string {
  const task = tookenTask(info);
  if (!task) return '';
  const routes = routesOf(info, task);
  if (task === 'video') {
    const prices = routes.flatMap((route) => (route.media?.unit === 'second' && route.media.price ? [route.media.price] : []));
    return prices.length ? `${dollars(Math.min(...prices))} за секунду видео` : '';
  }
  const rates = routes.flatMap((route) => (route.rates && route.rates.length >= 2 ? [route.rates] : []));
  const cheapest = rates.sort((a, b) => a[0]! + a[1]! - (b[0]! + b[1]!))[0];
  return cheapest ? `от ${dollars(cheapest[0]!)} / ${dollars(cheapest[1]!)} за миллион токенов (вход / ответ)` : '';
}

const field = (name: string, label: string, required = false) => ({ name, path: [name], label, required });

function videoFields(routes: TookenRoute[]): ModelField[] {
  const seconds = [...new Set(routes.flatMap((route) => route.media?.seconds ?? []))].sort((a, b) => a - b);
  const frame: ModelField[] = routes.some((route) => route.media?.first_frame)
    ? [{ ...field('image', 'First frame'), type: 'media', accepts: ['image'], description: 'PNG, JPEG или WebP до 8 МБ' }]
    : [];
  return [
    ...frame,
    { ...field('prompt', 'Prompt', true), type: 'text', multiline: true },
    ...(seconds.length ? [{ ...field('seconds', 'Seconds', true), type: 'select' as const, options: seconds, default: seconds[0]! }] : []),
    { ...field('aspect_ratio', 'Aspect ratio'), type: 'select', options: ['16:9', '9:16'], default: '16:9' },
  ];
}

/** For Tooken the `version` of a manifest is the task. Null if the editor cannot run the model. */
export function tookenModel(info: TookenInfo): ModelManifest | null {
  const task = tookenTask(info);
  if (!task) return null;
  const routes = routesOf(info, task);
  const sees = routes.some((route) => route.capabilities?.vision);
  const fields = task === 'video' ? videoFields(routes) : CHAT_FIELDS.filter((input) => sees || input.type !== 'media');
  const frame = fields.some((input) => input.type === 'media');
  return {
    type: modelType('tooken', info.id),
    provider: 'tooken',
    model: info.id,
    version: task === 'chat' ? 'text-to-text' : frame ? 'image-to-video' : 'text-to-video',
    title: info.display_name || info.id,
    description: [info.vendor, tookenPrice(info)].filter(Boolean).join(' · '),
    fields,
    outputs: task === 'video'
      ? [{ name: 'video', path: ['video'], label: 'Video', kind: 'video' }]
      : [{ name: 'text', path: ['text'], label: 'Text', kind: 'string' }],
  };
}
