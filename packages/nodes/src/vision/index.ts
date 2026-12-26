import { defineNode, Param, Port, type MediaFile } from '@remppeg/node-sdk';

const MODEL = Param.select({
  label: 'Model',
  default: 'person',
  options: [
    { value: 'person', label: 'Person' },
    { value: 'fast', label: 'Person, fast' },
    { value: 'objects', label: 'People and things' },
  ],
  description: 'Person — точные края у людей. Fast — быстрее, для говорящей головы. Things — ещё животные, машины, мебель, но грубее.',
});

const mask = {
  threshold: Param.number({
    label: 'Threshold', default: 0.5, min: 0.1, max: 0.9, step: 0.05,
    description: 'Выше — вырезается строже, ниже — захватывает больше',
  }),
  feather: Param.number({ label: 'Feather', default: 1, min: 0, max: 20, step: 0.5, unit: 'px' }),
  shrink: Param.number({
    label: 'Shrink', default: 0, min: -10, max: 10, integer: true, unit: 'px',
    description: 'Поджимает край, чтобы не было каймы; отрицательное расширяет',
  }),
  crop: Param.boolean({ label: 'Crop to subject', default: false }),
};

const replacement = {
  background: Param.select({
    label: 'Background',
    default: 'transparent',
    options: [
      { value: 'transparent', label: 'Transparent' },
      { value: 'color', label: 'Color' },
      { value: 'blur', label: 'Blur' },
      { value: 'media', label: 'From input' },
    ],
  }),
  color: Param.color({ label: 'Color', default: '#00B140' }),
  blur: Param.number({ label: 'Blur', default: 24, min: 4, max: 80, step: 1, unit: 'px' }),
};

const present = (files: Record<string, MediaFile | undefined>) =>
  Object.fromEntries(Object.entries(files).filter((entry): entry is [string, MediaFile] => !!entry[1]));

export const RemoveBackgroundNode = defineNode({
  id: 'vision.remove-background',
  meta: {
    title: 'Remove Background',
    category: 'vision',
    icon: 'material-symbols:person-cancel-rounded',
    description: 'Убирает или заменяет фон за человеком в видео (MediaPipe, локально и бесплатно)',
  },
  inputs: {
    video: Port.video({ label: 'Video' }),
    backdrop: Port.image({ label: 'Background', accepts: ['video'], optional: true }),
  },
  outputs: { video: Port.video({ label: 'Result' }), matte: Port.video({ label: 'Matte' }) },
  params: {
    model: MODEL,
    ...replacement,
    ...mask,
    smoothing: Param.number({
      label: 'Smoothing', default: 0.3, min: 0, max: 0.9, step: 0.05,
      description: 'Убирает дрожание края между кадрами; много — край отстаёт при быстром движении',
    }),
  },
  async processing({ inputs, params, ctx }) {
    const out = await ctx.ml({
      task: 'background', inputs: present({ video: inputs.video, backdrop: inputs.backdrop }), options: { ...params },
    });
    return { video: out.result!, matte: out.matte! };
  },
});

export const RemoveImageBackgroundNode = defineNode({
  id: 'vision.remove-image-background',
  meta: {
    title: 'Remove Image Background',
    category: 'vision',
    icon: 'material-symbols:person-cancel-rounded',
    description: 'Убирает или заменяет фон на картинке (MediaPipe, локально и бесплатно)',
  },
  inputs: {
    image: Port.image({ label: 'Image' }),
    backdrop: Port.image({ label: 'Background', optional: true }),
  },
  outputs: { image: Port.image({ label: 'Result' }), matte: Port.image({ label: 'Matte' }) },
  params: { model: MODEL, ...replacement, ...mask },
  async processing({ inputs, params, ctx }) {
    const out = await ctx.ml({
      task: 'background', inputs: present({ image: inputs.image, backdrop: inputs.backdrop }), options: { ...params },
    });
    return { image: out.result!, matte: out.matte! };
  },
});

const target = Param.select({
  label: 'Target',
  default: 'face',
  options: [
    { value: 'face', label: 'Faces' },
    { value: 'person', label: 'People' },
    { value: 'hand', label: 'Hands' },
    { value: 'pose', label: 'Poses' },
    { value: 'object', label: 'Objects' },
  ],
});

/** A choice of what the object detector knows (the COCO classes people actually film). */
const object = Param.select({
  label: 'Object',
  default: 'cat',
  description: 'Что искать, если Target — Objects',
  options: [
    'cat', 'dog', 'bird', 'horse', 'car', 'bicycle', 'motorcycle', 'bus', 'truck', 'sports ball', 'skateboard',
    'bottle', 'cup', 'cell phone', 'laptop', 'book', 'backpack', 'handbag', 'chair', 'potted plant',
  ].map((value) => ({ value, label: value })),
});

export const TrackNode = defineNode({
  id: 'vision.track',
  meta: {
    title: 'Track',
    category: 'vision',
    icon: 'material-symbols:frame-inspect-rounded',
    description: 'Находит и ведёт по кадрам лица, людей, руки, позы или предметы: рамки, размытие, стикер (MediaPipe)',
  },
  inputs: {
    video: Port.video({ label: 'Video' }),
    layer: Port.image({ label: 'Sticker', optional: true }),
  },
  outputs: { video: Port.video({ label: 'Result' }), data: Port.string({ label: 'Tracks (JSON)' }) },
  params: {
    target,
    label: object,
    effect: Param.select({
      label: 'Effect',
      default: 'boxes',
      options: [
        { value: 'boxes', label: 'Boxes' },
        { value: 'blur', label: 'Blur' },
        { value: 'pixelate', label: 'Pixelate' },
        { value: 'sticker', label: 'Sticker' },
        { value: 'none', label: 'Data only' },
      ],
    }),
    scale: Param.number({ label: 'Sticker size', default: 1.2, min: 0.2, max: 4, step: 0.1, unit: '×' }),
    place: Param.select({
      label: 'Sticker place',
      default: 'center',
      options: [
        { value: 'center', label: 'Over' },
        { value: 'above', label: 'Above' },
        { value: 'below', label: 'Below' },
      ],
    }),
    smoothing: Param.number({ label: 'Smoothing', default: 0.5, min: 0, max: 0.95, step: 0.05 }),
  },
  async processing({ inputs, params, ctx }) {
    const out = await ctx.ml({
      task: 'track', inputs: present({ video: inputs.video, layer: inputs.layer }), options: { ...params },
    });
    return { video: out.video!, data: await ctx.readText(out.data!) };
  },
});

export const ReframeNode = defineNode({
  id: 'vision.reframe',
  meta: {
    title: 'Auto Reframe',
    category: 'vision',
    icon: 'material-symbols:center-focus-strong-rounded',
    description: 'Кадрирует горизонтальное видео в вертикальное и ведёт камеру за лицом или человеком',
  },
  inputs: { video: Port.video({ label: 'Video' }) },
  outputs: { video: Port.video({ label: 'Result' }) },
  params: {
    aspect: Param.select({
      label: 'Aspect',
      default: '9:16',
      options: ['9:16', '4:5', '1:1', '16:9'].map((value) => ({ value, label: value })),
    }),
    target,
    label: object,
    smoothing: Param.number({ label: 'Camera smoothness', default: 1, min: 0.1, max: 5, step: 0.1, unit: 's' }),
    height: Param.optionalNumber({ label: 'Height', min: 120, max: 3840, integer: true }),
  },
  async processing({ inputs, params, ctx }) {
    const out = await ctx.ml({ task: 'reframe', inputs: { video: inputs.video }, options: { ...params } });
    return { video: out.video! };
  },
});
