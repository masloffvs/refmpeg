/**
 * A character is made once, in its own editor, and then used by any project: "Персонаж" brings it
 * onto the canvas, "Персонаж2Сцена" draws it in a scene with the chosen provider and model.
 */
import {
  CHARACTER_VIEWS, defineNode, NodeError, Param, Port,
  type CharacterValue, type CharacterView, type MediaFile, type ModelCall,
} from '@remppeg/node-sdk';
import { GEMINI_IMAGE_MODELS, GEMINI_RATIOS } from '../ai/nano-banana.ts';

export const CharacterNode = defineNode({
  id: 'character.actor',
  runtime: 'inline',
  meta: {
    title: 'Персонаж',
    category: 'character',
    icon: 'material-symbols:person-outline-rounded',
    description: 'Персонаж из редактора персонажей: его фотографии и описание. Один и тот же во всех проектах',
  },
  inputs: {},
  outputs: { character: Port.character({ label: 'Персонаж' }) },
  params: { character: Param.character({ label: 'Персонаж' }) },
  processing: ({ params }) => ({ character: params.character }),
});

/* ── Who can draw a character ────────────────────────────────────────────── */

const RATIOS = ['9:16', '16:9', '1:1', '3:4', '4:3', '2:3', '3:2', '4:5', '5:4', '21:9'] as const;
type Ratio = (typeof RATIOS)[number];
const SIZES = ['1K', '2K', '4K'] as const;
type Size = (typeof SIZES)[number];

const PROVIDERS = { gemini: 'Google Gemini', fal: 'fal.ai', replicate: 'Replicate', apipass: 'ApiPass' } as const;
export type SceneProvider = keyof typeof PROVIDERS;

interface Request {
  prompt: string;
  /** The photos of the character, then the background if there is one. */
  images: MediaFile[];
  ratio: Ratio;
  /** Null leaves it to the model. */
  size: Size | null;
}

export interface SceneModel {
  provider: SceneProvider;
  label: string;
  ratios: readonly Ratio[];
  /** Empty: the model picks its size itself. */
  sizes: readonly Size[];
  /** How many pictures one request takes. */
  maxImages: number;
  request(request: Request): Omit<ModelCall, 'accountId'>;
}

const geminiModel = (model: keyof typeof GEMINI_IMAGE_MODELS): SceneModel => {
  const { label, sizes, ratios } = GEMINI_IMAGE_MODELS[model];
  return {
    provider: 'gemini',
    label,
    ratios: RATIOS.filter((ratio) => GEMINI_RATIOS.indexOf(ratio) < ratios),
    sizes: SIZES.filter((size) => (sizes as readonly string[]).includes(size)),
    maxImages: 14,
    request: ({ prompt, images, ratio, size }) => ({
      provider: 'gemini',
      model,
      input: {
        input: [{ type: 'text', text: prompt }, ...images.map((image) => ({ type: 'image', image }))],
        response_format: { type: 'image', image_size: size ?? '1K', aspect_ratio: ratio },
      },
    }),
  };
};

/** Seedream is told the size in pixels: the area of the named square, shaped to the ratio. */
function pixels(ratio: Ratio, size: Size | null) {
  const [x, y] = ratio.split(':').map(Number) as [number, number];
  const side = size === '4K' ? 4096 : 2048;
  const clamp = (value: number) => Math.min(4096, Math.max(1024, Math.round(value / 8) * 8));
  return { width: clamp(side * Math.sqrt(x / y)), height: clamp(side * Math.sqrt(y / x)) };
}

const SEEDREAM_RATIOS = RATIOS.filter((ratio) => ratio !== '4:5' && ratio !== '5:4');

export const SCENE_MODELS = {
  'gemini-nano-banana-3': geminiModel('gemini-nano-banana-3'),
  'gemini-nano-banana-2.1': geminiModel('gemini-nano-banana-2.1'),
  'gemini-3-pro-image': geminiModel('gemini-3-pro-image'),
  'gemini-3.1-flash-lite-image': geminiModel('gemini-3.1-flash-lite-image'),

  'fal-ai/nano-banana-pro/edit': {
    provider: 'fal', label: 'Nano Banana Pro', ratios: RATIOS, sizes: SIZES, maxImages: 14,
    request: ({ prompt, images, ratio, size }) => ({
      provider: 'fal', model: 'fal-ai/nano-banana-pro/edit',
      input: { prompt, image_urls: images, aspect_ratio: ratio, ...(size ? { resolution: size } : {}) },
    }),
  },
  'fal-ai/nano-banana/edit': {
    provider: 'fal', label: 'Nano Banana', ratios: RATIOS, sizes: [], maxImages: 10,
    request: ({ prompt, images, ratio }) => ({
      provider: 'fal', model: 'fal-ai/nano-banana/edit',
      input: { prompt, image_urls: images, aspect_ratio: ratio },
    }),
  },
  'fal-ai/bytedance/seedream/v4/edit': {
    provider: 'fal', label: 'Seedream 4', ratios: RATIOS, sizes: ['2K', '4K'], maxImages: 10,
    request: ({ prompt, images, ratio, size }) => ({
      provider: 'fal', model: 'fal-ai/bytedance/seedream/v4/edit',
      input: { prompt, image_urls: images, image_size: pixels(ratio, size) },
    }),
  },

  'google/nano-banana-pro': {
    provider: 'replicate', label: 'Nano Banana Pro', ratios: RATIOS, sizes: SIZES, maxImages: 14,
    request: ({ prompt, images, ratio, size }) => ({
      provider: 'replicate', model: 'google/nano-banana-pro',
      input: { prompt, image_input: images, aspect_ratio: ratio, output_format: 'png', ...(size ? { resolution: size } : {}) },
    }),
  },
  'google/nano-banana': {
    provider: 'replicate', label: 'Nano Banana', ratios: RATIOS, sizes: [], maxImages: 10,
    request: ({ prompt, images, ratio }) => ({
      provider: 'replicate', model: 'google/nano-banana',
      input: { prompt, image_input: images, aspect_ratio: ratio, output_format: 'png' },
    }),
  },
  'bytedance/seedream-4': {
    provider: 'replicate', label: 'Seedream 4', ratios: SEEDREAM_RATIOS, sizes: SIZES, maxImages: 10,
    request: ({ prompt, images, ratio, size }) => ({
      provider: 'replicate', model: 'bytedance/seedream-4',
      input: { prompt, image_input: images, aspect_ratio: ratio, ...(size ? { size } : {}) },
    }),
  },

  // For ApiPass the `version` of a request is the task of the model.
  'apipass:nano-banana-3': {
    provider: 'apipass', label: 'Nano Banana 3', ratios: RATIOS, sizes: SIZES, maxImages: 14,
    request: ({ prompt, images, ratio, size }) => ({
      provider: 'apipass', model: 'google/nano-banana-3', version: 'text-to-image',
      input: { prompt, image_urls: images, size: ratio, ...(size ? { resolution: size } : {}) },
    }),
  },
  'apipass:seedream-4.5': {
    provider: 'apipass', label: 'Seedream 4.5', ratios: SEEDREAM_RATIOS, sizes: ['2K', '4K'], maxImages: 14,
    request: ({ prompt, images, ratio, size }) => ({
      provider: 'apipass', model: 'bytedance/seedream-4.5', version: 'text-to-image',
      input: { prompt, image_urls: images, aspect_ratio: ratio, quality: size === '4K' ? 'high' : 'basic' },
    }),
  },
} as const satisfies Record<string, SceneModel>;

type ModelId = keyof typeof SCENE_MODELS;
const MODEL_IDS = Object.keys(SCENE_MODELS) as ModelId[];

/** A model left over from another provider counts as not chosen: the usual one of the provider draws. */
export function sceneModel(provider: SceneProvider, model: string): SceneModel {
  const chosen: SceneModel | undefined = SCENE_MODELS[model as ModelId];
  if (chosen?.provider === provider) return chosen;
  return SCENE_MODELS[MODEL_IDS.find((id) => SCENE_MODELS[id].provider === provider)!];
}

/* ── What is asked for ───────────────────────────────────────────────────── */

/** One photo of every view first, in the order of `CHARACTER_VIEWS`, then the second ones. */
export function pickPhotos<T extends { view: CharacterView }>(photos: readonly T[], room: number): T[] {
  const byView = (Object.keys(CHARACTER_VIEWS) as CharacterView[]).map((view) => photos.filter((photo) => photo.view === view));
  const rounds = Math.max(0, ...byView.map((group) => group.length));
  return Array.from({ length: rounds }, (_, i) => byView.flatMap((group) => group[i] ?? [])).flat().slice(0, room);
}

/** What the models are told a photo shows. */
const SHOWS: Record<CharacterView, string> = {
  face: 'close-up of the face',
  front: 'front view',
  full: 'full body',
  quarter: 'three-quarter view',
  profile: 'side profile',
  back: 'view from behind',
  other: 'another detail',
};

export function scenePrompt(
  character: Pick<CharacterValue, 'description'>,
  views: readonly CharacterView[],
  scene: string,
  background: boolean,
): string {
  const last = views.length + 1;
  const references = views.map((view, i) => `image ${i + 1} is the ${SHOWS[view]}`).join(', ');
  return [
    'Make one new picture of the character shown in the reference photos.',
    `Reference photos of this one character: ${references}.`,
    'Keep the identity exactly as in the references: face, hair, skin, body type, proportions and distinctive marks. Do not copy their backgrounds, poses or framing. Keep their visual style unless the scene asks for another.',
    ...(character.description.trim() ? [`Description of the character: ${character.description.trim()}`] : []),
    ...(background
      ? [`Image ${last} is the background, not a reference of the character. Put the character into that very place: keep its location, camera angle and lighting, and match the scale, perspective, light and shadows of the character to it.`]
      : []),
    ...(scene ? [`Scene: ${scene}`] : []),
    'Return a single picture with the character in it once: no collage, no reference sheet, no captions.',
  ].join('\n');
}

/** The ratio of the model nearest to the background, so that the scene is not cropped or padded. */
function nearestRatio(ratios: readonly Ratio[], width: number, height: number): Ratio {
  const off = (ratio: Ratio) => {
    const [x, y] = ratio.split(':').map(Number) as [number, number];
    return Math.abs(Math.log((width / height) / (x / y)));
  };
  return ratios.reduce((best, ratio) => (off(ratio) < off(best) ? ratio : best));
}

/** The address, or the data URL, of the picture in the answer of each provider. */
function pictureIn(provider: SceneProvider, answer: unknown): string | undefined {
  const { images, image, text } = (answer ?? {}) as { images?: unknown[]; image?: unknown[]; text?: string };
  const found = provider === 'gemini'
    ? images?.at(-1) // With thinking on, drafts come first and the final picture is the last one.
    : provider === 'fal'
      ? (images?.[0] as { url?: unknown } | undefined)?.url
      : provider === 'replicate'
        ? (Array.isArray(answer) ? answer[0] : answer)
        : image?.[0];
  if (typeof found === 'string' && found !== '') return found;
  if (provider === 'gemini' && text) throw new NodeError(`Gemini не нарисовал картинку: ${text.slice(0, 500)}`);
  return undefined;
}

export const CharacterSceneNode = defineNode({
  id: 'character.scene',
  runtime: 'remote',
  meta: {
    title: 'Персонаж2Сцена',
    category: 'character',
    icon: 'material-symbols:person-pin-circle-outline-rounded',
    description: 'Рисует персонажа в нужной сцене выбранной нейросетью. Можно подключить картинку фона',
  },
  inputs: {
    character: Port.character({ label: 'Персонаж' }),
    background: Port.image({ label: 'Фон', optional: true }),
  },
  outputs: { image: Port.image({ label: 'Image' }) },
  params: {
    provider: Param.select({
      label: 'Провайдер',
      default: 'gemini',
      options: (Object.keys(PROVIDERS) as SceneProvider[]).map((value) => ({ value, label: PROVIDERS[value] })),
    }),
    account: Param.account({ provider: { from: 'provider' } }),
    model: Param.select({
      label: 'Модель',
      default: 'gemini-nano-banana-3',
      filterBy: 'provider',
      options: MODEL_IDS.map((value) => ({ value, label: SCENE_MODELS[value].label, when: SCENE_MODELS[value].provider })),
    }),
    prompt: Param.text({
      label: 'Сцена', default: '', multiline: true, maxLength: 20_000, connectable: true,
      placeholder: 'Где персонаж, что делает, как снят',
    }),
    aspectRatio: Param.select({
      label: 'Формат',
      default: 'auto',
      options: [{ value: 'auto', label: 'Как фон, без него 9:16' }, ...RATIOS.map((value) => ({ value, label: value }))],
    }),
    size: Param.select({
      label: 'Размер',
      default: 'auto',
      options: [{ value: 'auto', label: 'Авто' }, ...SIZES.map((value) => ({ value, label: value }))],
    }),
  },
  validate({ provider, model, aspectRatio, size }) {
    const { label, ratios, sizes } = sceneModel(provider, model);
    if (size !== 'auto' && !sizes.includes(size)) return `${label} не умеет ${size}`;
    if (aspectRatio !== 'auto' && !ratios.includes(aspectRatio)) return `${label} не умеет ${aspectRatio}`;
    return null;
  },
  async processing({ inputs, params, ctx }) {
    const { character, background } = inputs;
    const scene = params.prompt.trim();
    if (!scene && !background) throw new NodeError('Опишите сцену или подключите фон');
    const model = sceneModel(params.provider, params.model);
    const photos = pickPhotos(character.photos, model.maxImages - (background ? 1 : 0));
    const { width, height } = background?.info ?? {};
    const ratio = params.aspectRatio !== 'auto'
      ? params.aspectRatio
      : width && height ? nearestRatio(model.ratios, width, height) : '9:16';
    const answer = await ctx.callModel({
      ...model.request({
        prompt: scenePrompt(character, photos.map((photo) => photo.view), scene, !!background),
        images: [...photos.map((photo) => photo.file), ...(background ? [background] : [])],
        ratio,
        size: params.size === 'auto' ? null : params.size,
      }),
      accountId: params.account,
    });
    const picture = pictureIn(model.provider, answer);
    if (!picture) throw new NodeError(`Модель не вернула картинку: ${JSON.stringify(answer)?.slice(0, 300) ?? 'пустой ответ'}`);
    return { image: await ctx.download(picture, 'image') };
  },
});
