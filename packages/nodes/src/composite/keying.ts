import {
  defineNode, ffColor, Param, Port,
  type MediaFile, type ParamValues, type ProcessingContext,
} from '@remppeg/node-sdk';
import { even, fitFilter } from '../filters.ts';

const foreground = Port.video({ label: 'Foreground' });
const layers = {
  foreground,
  background: Port.image({ label: 'Background', accepts: ['video'], optional: true }),
};
const composite = { video: Port.video({ label: 'Composite' }) };
const matte = { video: Port.video({ label: 'Matte' }) };

const key = {
  color: Param.color({ label: 'Key color', default: '#00B140', sampleFrom: 'foreground' }),
  similarity: Param.number({
    label: 'Similarity', default: 0.15, min: 0.01, max: 0.6, step: 0.01, connectable: true,
    description: 'Чем выше значение, тем больше близких оттенков исчезнет.',
  }),
  blend: Param.number({
    label: 'Edge blend', default: 0.05, min: 0, max: 0.5, step: 0.01, connectable: true,
  }),
};

const edges = {
  expand: Param.number({
    label: 'Expand', default: 0, min: -6, max: 6, integer: true, unit: 'px',
    description: 'Отрицательные значения сужают маску, положительные расширяют.',
  }),
  feather: Param.number({
    label: 'Feather', default: 0, min: 0, max: 20, step: 0.5, unit: 'px',
  }),
  invert: Param.boolean({ label: 'Invert mask', default: false }),
};

const composition = {
  despill: Param.select({
    label: 'Despill', default: 'off',
    description: 'Убирает цветные рефлексы экрана с объекта.',
    options: [
      { value: 'off', label: 'Off' },
      { value: 'green', label: 'Green' },
      { value: 'blue', label: 'Blue' },
    ],
  }),
  strength: Param.number({ label: 'Despill strength', default: 75, min: 0, max: 100, step: 1, unit: '%' }),
  fit: Param.select({
    label: 'Background fit', default: 'cover',
    options: [
      { value: 'cover', label: 'Cover' },
      { value: 'contain', label: 'Contain' },
      { value: 'stretch', label: 'Stretch' },
    ],
  }),
  fill: Param.color({
    label: 'Fill color', default: '#000000',
    description: 'Цвет фона без подключения Background и цвет полей в режиме Contain.',
  }),
};

function chromaMask({ color, similarity, blend }: ParamValues<typeof key>) {
  return `format=yuva444p,chromakey=${ffColor(color)}:${similarity}:${blend},alphaextract`;
}

/** Work on full-range grayscale only. Never erode or blur the subject itself. */
function refine({ expand, feather, invert }: ParamValues<typeof edges>): string[] {
  return [
    ...(invert ? ['negate'] : []),
    ...Array<string>(Math.abs(expand)).fill(expand < 0 ? 'erosion' : 'dilation'),
    ...(feather > 0 ? [`gblur=sigma=${feather}`] : []),
  ];
}

function cleanSpill({ despill, strength }: ParamValues<typeof composition>) {
  if (despill === 'off' || strength === 0) return 'null';
  const scale = -strength / 100;
  // FFmpeg defaults to subtracting green even in blue-screen mode.
  return `despill=type=${despill}:green=${despill === 'green' ? scale : 0}:blue=${despill === 'blue' ? scale : 0}`;
}

const frameSize = ({ info }: MediaFile) => [even(info.width ?? 1920), even(info.height ?? 1080)] as const;

async function renderMatte(ctx: ProcessingContext, source: MediaFile, mask: string, params: ParamValues<typeof edges>) {
  const [w, h] = frameSize(source);
  const video = ctx.tempFile('.mp4');
  await ctx.ffmpeg().input(source.path)
    .videoFilter(`scale=${w}:${h}`, mask, ...refine(params), 'scale=in_range=full:out_range=tv', 'format=yuv420p')
    .output(video, { audio: 'none', crf: 10 })
    .run();
  return { video };
}

async function compose(
  ctx: ProcessingContext,
  inputs: { foreground: MediaFile; background?: MediaFile },
  mask: string | MediaFile,
  params: ParamValues<typeof edges & typeof composition>,
) {
  const { foreground, background } = inputs;
  const [w, h] = frameSize(foreground);
  const fill = ffColor(params.fill);
  const video = ctx.tempFile('.mp4');
  const command = ctx.ffmpeg().input(foreground.path);
  const internal = typeof mask === 'string';
  const maskSource = internal ? `[key]${mask}` : `[1:v]setpts=PTS-STARTPTS,scale=${w}:${h},format=gray`;
  if (!internal) command.input(mask.path);
  command.complexFilter(
    `[0:v]setpts=PTS-STARTPTS,scale=${w}:${h},format=yuv444p,` +
      (internal ? 'split=3[clock][subject][key]' : 'split[clock][subject]'),
    [maskSource, ...refine(params)].join(',') + '[mask]',
    `[subject]${cleanSpill(params)},format=yuva444p[clean]`,
    '[clean][mask]alphamerge[cutout]',
  );
  // Drive both overlays from the foreground. A still or a shorter video holds
  // its last frame, even when the foreground's duration is unknown.
  if (background) {
    command.input(background.path).complexFilter(
      `[${internal ? 1 : 2}:v]setpts=PTS-STARTPTS,${fitFilter(w, h, params.fit, fill)},format=yuv444p[layer]`,
      '[clock][layer]overlay=format=yuv444[bg]',
    );
  } else {
    command.complexFilter(`[clock]drawbox=color=${fill}:t=fill[bg]`);
  }
  await command.complexFilter('[bg][cutout]overlay=format=yuv444[v]')
    .map('[v]', '0:a?')
    .expectDuration(foreground.info.duration)
    // The overlay time base can otherwise leave the last MP4 sample with zero duration.
    .output(video, { fps: foreground.info.fps ?? undefined })
    .run();
  return { video };
}

export const ChromaKeyNode = defineNode({
  id: 'composite.chromakey',
  version: 2,
  meta: {
    title: 'Chroma Key',
    category: 'composite',
    icon: 'material-symbols:person-remove-outline-rounded',
    description: 'Хромакей заменяет однотонный фон на видео, картинку или цвет.',
  },
  inputs: layers,
  outputs: composite,
  params: { ...key, ...edges, ...composition },
  processing: ({ inputs, params, ctx }) => compose(ctx, inputs, chromaMask(params), params),
});

export const ChromaMatteNode = defineNode({
  id: 'composite.chroma-matte',
  meta: {
    title: 'Chroma Matte',
    category: 'composite',
    icon: 'material-symbols:filter-b-and-w-rounded',
    description: 'Маска по цвету для хромакея. Белый сохраняет объект, чёрный открывает фон.',
  },
  inputs: { foreground },
  outputs: matte,
  params: { ...key, ...edges },
  processing: ({ inputs, params, ctx }) => renderMatte(ctx, inputs.foreground, chromaMask(params), params),
});

export const LumaMatteNode = defineNode({
  id: 'composite.luma-matte',
  meta: {
    title: 'Luma Matte',
    category: 'composite',
    icon: 'material-symbols:contrast-rounded',
    description: 'Маска по яркости. Тени станут чёрными, светлые участки — белыми.',
  },
  inputs: { video: Port.video({ label: 'Source' }) },
  outputs: matte,
  params: {
    black: Param.number({ label: 'Black point', default: 20, min: 0, max: 99, step: 1, unit: '%', connectable: true }),
    white: Param.number({ label: 'White point', default: 80, min: 1, max: 100, step: 1, unit: '%', connectable: true }),
    ...edges,
  },
  validate: ({ black, white }) => black >= white ? 'White point должен быть выше Black point' : null,
  processing({ inputs, params, ctx }) {
    const { black, white } = params;
    const mask = `format=gray,lut=y='clip((val*100-255*${black})/(${white}-${black}),0,255)'`;
    return renderMatte(ctx, inputs.video, mask, params);
  },
});

export const MaskCompositeNode = defineNode({
  id: 'composite.mask',
  meta: {
    title: 'Mask Composite',
    category: 'composite',
    icon: 'material-symbols:layers-rounded',
    description: 'Смешивает слои по маске из видео или картинки. Белый показывает Foreground, чёрный — фон.',
  },
  inputs: { ...layers, mask: Port.video({ label: 'Mask', accepts: ['image'] }) },
  outputs: composite,
  params: { ...edges, ...composition },
  processing: ({ inputs, params, ctx }) => compose(ctx, inputs, inputs.mask, params),
});
