import { defineNode, inList, NodeError, Param, Port, type MediaFile } from '@remppeg/node-sdk';

export const GEMINI_RATIOS = ['1:1', '16:9', '9:16', '4:3', '3:4', '3:2', '2:3', '5:4', '4:5', '21:9', '4:1', '1:4', '8:1', '1:8'] as const;
export const GEMINI_IMAGE_MODELS = {
  'gemini-nano-banana-3': { label: 'Nano Banana 3', sizes: ['1K', '2K', '4K', '8K'], ratios: 14 },
  'gemini-nano-banana-2.1': { label: 'Nano Banana 2.1', sizes: ['1K', '2K', '4K'], ratios: 14 },
  'gemini-3-pro-image': { label: 'Nano Banana Pro', sizes: ['1K', '2K', '4K'], ratios: 10 },
  'gemini-3.1-flash-lite-image': { label: 'Nano Banana 2 Lite', sizes: ['1K'], ratios: 14 },
} as const;
type ModelId = keyof typeof GEMINI_IMAGE_MODELS;

/** Straight from Google, on a Gemini key. The same models also live on fal and Replicate. */
export const NanoBananaNode = defineNode({
  id: 'ai.nano-banana',
  runtime: 'remote',
  meta: {
    title: 'Nano Banana',
    category: 'ai',
    icon: 'material-symbols:image-search-outline-rounded',
    description: 'Google Gemini: рисует картинку по описанию или правит ту, что пришла на вход',
  },
  inputs: Port.list('image', 'images', { label: 'Image', max: 14 }),
  outputs: { image: Port.image({ label: 'Image' }), text: Port.string({ label: 'Comment', optional: true }) },
  params: {
    account: Param.account({ provider: 'gemini' }),
    prompt: Param.text({
      label: 'Prompt', default: '', multiline: true, maxLength: 50_000, connectable: true,
      placeholder: 'Что нарисовать или что изменить',
    }),
    model: Param.select({
      label: 'Model',
      default: 'gemini-nano-banana-3',
      options: (Object.keys(GEMINI_IMAGE_MODELS) as ModelId[]).map((value) => ({ value, label: GEMINI_IMAGE_MODELS[value].label })),
    }),
    aspectRatio: Param.select({
      label: 'Aspect ratio',
      default: 'auto',
      options: [{ value: 'auto', label: 'Авто' }, ...GEMINI_RATIOS.map((value) => ({ value, label: value }))],
    }),
    size: Param.select({
      label: 'Size',
      default: '1K',
      options: (['1K', '2K', '4K', '8K'] as const).map((value) => ({ value, label: value })),
    }),
    background: Param.select({
      label: 'Background',
      default: 'auto',
      options: [
        { value: 'auto', label: 'Авто' },
        { value: 'transparent', label: 'Прозрачный' },
        { value: 'opaque', label: 'Сплошной' },
      ],
    }),
  },
  validate({ prompt, model, aspectRatio, size, background }) {
    const { label, sizes, ratios } = GEMINI_IMAGE_MODELS[model];
    if (prompt.trim() === '') return 'Заполните «Prompt»';
    if (!(sizes as readonly string[]).includes(size)) return `${label} не умеет ${size}`;
    if (aspectRatio !== 'auto' && GEMINI_RATIOS.indexOf(aspectRatio) >= ratios) return `${label} не умеет ${aspectRatio}`;
    if (background !== 'auto' && model !== 'gemini-nano-banana-3') return 'Фон выбирает только Nano Banana 3';
    return null;
  },
  async processing({ inputs, params, ctx }) {
    const { prompt, model, aspectRatio, size, background } = params;
    // The worker replaces each file with its MIME type and base64.
    const pictures = inList(inputs as Record<string, MediaFile | undefined>, 'images');
    const { images, text } = (await ctx.callModel({
      provider: 'gemini',
      accountId: params.account,
      model,
      input: {
        input: [{ type: 'text', text: prompt }, ...pictures.map((image) => ({ type: 'image', image }))],
        response_format: {
          type: 'image',
          image_size: size,
          ...(aspectRatio === 'auto' ? {} : { aspect_ratio: aspectRatio }),
          ...(background === 'auto' ? {} : { background }),
        },
      },
    })) as { images: string[]; text: string };
    // With thinking on, drafts come first and the final picture is the last one.
    const last = images.at(-1);
    if (!last) throw new NodeError(`Gemini не нарисовал картинку${text ? `: ${text.slice(0, 500)}` : ''}`);
    return { image: await ctx.download(last, 'image'), text: text || undefined };
  },
});
