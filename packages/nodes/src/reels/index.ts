import { defineNode, ffColor, NodeError, Param, Port, type MediaFile } from '@remppeg/node-sdk';
import { even } from '../filters.ts';

export * from './ass.ts';
export * from './captions.ts';

const SIZES = {
  '1080': [1080, 1920],
  '720': [720, 1280],
} as const;
const size = Param.select({
  label: 'Size',
  default: '1080',
  options: [
    { value: '1080', label: '1080 × 1920' },
    { value: '720', label: '720 × 1280' },
  ],
});

/** Fills the box, cutting what sticks out. */
const cover = (width: number, height: number) =>
  `scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height},setsar=1`;

/** A talking head is a video whose background is already gone. */
function cutOut(head: MediaFile): void {
  if (!/yuva|rgba|bgra|argb|abgr|gbrap/.test(head.info.pixelFormat ?? '')) {
    throw new NodeError('В Head нужно видео без фона: подключите выход ноды Remove Background (Transparent)');
  }
}

const sound = Param.select({
  label: 'Sound',
  default: 'main',
  options: [
    { value: 'main', label: 'Video' },
    { value: 'head', label: 'Head' },
    { value: 'both', label: 'Both' },
  ],
});

/** Audio of the result: input 0 is the video, `head` is the index of the head. */
function soundMap(choice: 'main' | 'head' | 'both', main: MediaFile, head: MediaFile | undefined, index: number) {
  const tracks = [
    ...(choice !== 'head' && main.info.hasAudio ? [0] : []),
    ...(choice !== 'main' && head?.info.hasAudio ? [index] : []),
  ];
  if (tracks.length === 2) {
    return { chains: [`[0:a][${index}:a]amix=inputs=2:duration=first:normalize=0,alimiter=limit=0.97[a]`], map: '[a]' };
  }
  return { chains: [] as string[], map: tracks.length ? `${tracks[0]}:a` : null };
}

const headParams = {
  headSize: Param.number({ label: 'Head size', default: 55, min: 15, max: 100, step: 1, unit: '% of width' }),
  side: Param.select({
    label: 'Head side',
    default: 'right',
    options: [
      { value: 'right', label: 'Right' },
      { value: 'left', label: 'Left' },
    ],
  }),
  offset: Param.number({ label: 'Head margin', default: 0, min: 0, max: 30, step: 0.5, unit: '%' }),
};

/** Puts input `index` in a lower corner of `[base]`. */
function overlayHead(width: number, index: number, side: 'right' | 'left', headSize: number, offset: number) {
  const margin = Math.round((width * offset) / 100);
  const x = side === 'right' ? `W-w-${margin}` : String(margin);
  return [
    `[${index}:v]scale=${even((width * headSize) / 100)}:-2,format=yuva420p[head]`,
    `[base][head]overlay=x=${x}:y=H-h-${margin}:eof_action=repeat,format=yuv420p[v]`,
  ];
}

export const ReelsSplitNode = defineNode({
  id: 'reels.split',
  meta: {
    title: 'Reels Split',
    category: 'reels',
    icon: 'material-symbols:splitscreen-rounded',
    description: 'Вертикальный кадр из двух видео, сверху и снизу, с плавным переходом; в углу может быть говорящая голова',
  },
  inputs: {
    top: Port.video({ label: 'Top' }),
    bottom: Port.video({ label: 'Bottom' }),
    head: Port.video({ label: 'Head (no background)', optional: true }),
  },
  outputs: { video: Port.video({ label: 'Result' }) },
  params: {
    size,
    ratio: Param.number({ label: 'Top share', default: 50, min: 25, max: 75, step: 1, unit: '%' }),
    blend: Param.number({ label: 'Transition', default: 160, min: 0, max: 500, step: 2, unit: 'px' }),
    ...headParams,
    audio: Param.select({
      label: 'Sound',
      default: 'top',
      options: [
        { value: 'top', label: 'Top' },
        { value: 'bottom', label: 'Bottom' },
        { value: 'head', label: 'Head' },
        { value: 'all', label: 'All' },
      ],
    }),
  },
  async processing({ inputs, params, ctx }) {
    const { top, bottom, head } = inputs;
    if (head) cutOut(head);
    const [width, height] = SIZES[params.size];
    const blend = even(params.blend || 2);
    const seam = even((height * params.ratio) / 100);
    // The halves reach into each other by the width of the transition.
    const upper = even(seam + blend / 2);
    const lower = even(height - seam + blend / 2);
    const duration = top.info.duration ?? 0;

    const fps = Math.min(60, top.info.fps ?? 30);
    const chains = [
      `[0:v]${cover(width, upper)},fps=${fps},format=yuva420p[t]`,
      `[1:v]${cover(width, lower)},fps=${fps},pad=${width}:${height}:0:${height - lower},format=yuv420p[b]`,
      // The fade of the top half is drawn once and reused for every frame.
      `color=c=white:s=${width}x${upper}:r=${fps}:d=1,format=gray,geq=lum='255*clip((${upper}-Y)/${blend},0,1)',trim=end_frame=1,loop=loop=-1:size=1,setpts=N/${fps}/TB[fade]`,
      `[t][fade]alphamerge=shortest=1[soft]`,
      `[b][soft]overlay=0:0:eof_action=repeat${head ? ',format=yuv420p[base]' : ',format=yuv420p[v]'}`,
      ...(head ? overlayHead(width, 2, params.side, params.headSize, params.offset) : []),
    ];

    const sources = [top, bottom, ...(head ? [head] : [])];
    const wanted = sources
      .map((file, index) => ({ file, index, role: ['top', 'bottom', 'head'][index] }))
      .filter(({ file, role }) => file.info.hasAudio && (params.audio === 'all' || params.audio === role));
    if (wanted.length > 1) {
      chains.push(`${wanted.map((w) => `[${w.index}:a]`).join('')}amix=inputs=${wanted.length}:duration=longest:normalize=0,alimiter=limit=0.97[a]`);
    }

    const outPath = ctx.tempFile('.mp4');
    const command = ctx.ffmpeg().input(top.path);
    // Shorter clips start over until the top one ends.
    for (const file of sources.slice(1)) command.input(file.path, '-stream_loop', '-1');
    command.complexFilter(...chains).map('[v]');
    if (wanted.length > 1) command.map('[a]');
    else if (wanted.length === 1) command.map(`${wanted[0]!.index}:a`);
    await command.setDuration(duration).output(outPath).run();
    return { video: outPath };
  },
});

export const TalkingHeadNode = defineNode({
  id: 'reels.head',
  meta: {
    title: 'Talking Head',
    category: 'reels',
    icon: 'material-symbols:account-box-outline',
    description: 'Ставит говорящую голову без фона в нижний угол поверх видео',
  },
  inputs: {
    video: Port.video({ label: 'Video' }),
    head: Port.video({ label: 'Head (no background)' }),
  },
  outputs: { video: Port.video({ label: 'Result' }) },
  params: { ...headParams, sound },
  async processing({ inputs, params, ctx }) {
    const { video, head } = inputs;
    cutOut(head);
    const width = even(video.info.width ?? 1080);
    const audio = soundMap(params.sound, video, head, 1);
    const outPath = ctx.tempFile('.mp4');
    const command = ctx
      .ffmpeg()
      .input(video.path)
      .input(head.path, '-stream_loop', '-1')
      .complexFilter('[0:v]scale=trunc(iw/2)*2:trunc(ih/2)*2[base]', ...overlayHead(width, 1, params.side, params.headSize, params.offset), ...audio.chains)
      .map('[v]');
    if (audio.map) command.map(audio.map);
    await command.setDuration(video.info.duration ?? 0).output(outPath).run();
    return { video: outPath };
  },
});

export const ReelsFillNode = defineNode({
  id: 'reels.fill',
  meta: {
    title: 'Blur Fill 9:16',
    category: 'reels',
    icon: 'material-symbols:blur-on-rounded',
    description: 'Горизонтальное видео в вертикальном кадре на размытом увеличенном фоне из него же',
  },
  inputs: { video: Port.video({ label: 'Video' }) },
  outputs: { video: Port.video({ label: 'Result' }) },
  params: {
    size,
    blur: Param.number({ label: 'Blur', default: 30, min: 2, max: 80, step: 1 }),
    dim: Param.number({ label: 'Darken background', default: 25, min: 0, max: 80, step: 5, unit: '%' }),
    zoom: Param.number({ label: 'Zoom', default: 100, min: 100, max: 220, step: 5, unit: '%' }),
  },
  async processing({ inputs, params, ctx }) {
    const { path, info } = inputs.video;
    const [width, height] = SIZES[params.size];
    const inner = even((width * params.zoom) / 100);
    const outPath = ctx.tempFile('.mp4');
    await ctx
      .ffmpeg()
      .input(path)
      .complexFilter(
        '[0:v]split[one][two]',
        // Blurred at a quarter of the size: it looks the same and costs a sixteenth.
        `[one]${cover(width / 4, height / 4)},gblur=sigma=${(params.blur / 4).toFixed(2)},eq=brightness=${(-params.dim / 200).toFixed(3)},scale=${width}:${height}[bg]`,
        `[two]scale=${inner}:${height}:force_original_aspect_ratio=decrease:force_divisible_by=2,crop='min(iw,${width})':ih[fg]`,
        '[bg][fg]overlay=(W-w)/2:(H-h)/2,format=yuv420p[v]',
      )
      .map('[v]', ...(info.hasAudio ? ['0:a'] : []))
      .output(outPath)
      .run();
    return { video: outPath };
  },
});

export const PunchZoomNode = defineNode({
  id: 'reels.punch',
  meta: {
    title: 'Punch Zoom',
    category: 'reels',
    icon: 'material-symbols:zoom-in-rounded',
    description: 'Наезды и отъезды через равные промежутки, чтобы говорящая голова не застывала',
  },
  inputs: { video: Port.video({ label: 'Video' }) },
  outputs: { video: Port.video({ label: 'Result' }) },
  params: {
    every: Param.number({ label: 'Change every', default: 3, min: 0.5, max: 30, step: 0.5, unit: 's', connectable: true }),
    zoom: Param.number({ label: 'Zoom', default: 15, min: 2, max: 60, step: 1, unit: '%' }),
    motion: Param.select({
      label: 'Motion',
      default: 'cut',
      options: [
        { value: 'cut', label: 'Jump cut' },
        { value: 'smooth', label: 'Smooth' },
      ],
    }),
  },
  async processing({ inputs, params, ctx }) {
    const { path, info } = inputs.video;
    const width = even(info.width ?? 1080);
    const height = even(info.height ?? 1920);
    const { every, zoom, motion } = params;
    // 0 on even stretches, 1 on odd ones; smooth glides between the two in 0.4 s.
    const phase = `mod(floor(t/${every}),2)`;
    const glide = `min(1,mod(t,${every})/0.4)`;
    const amount = motion === 'cut' ? phase : `if(lt(t,${every}),0,${phase}*${glide}+(1-${phase})*(1-${glide}))`;
    const factor = `(1+${(zoom / 100).toFixed(3)}*${amount})`;
    const outPath = ctx.tempFile('.mp4');
    await ctx
      .ffmpeg()
      .input(path)
      .videoFilter(
        `scale=w='trunc(${width}*${factor}/2)*2':h='trunc(${height}*${factor}/2)*2':eval=frame`,
        // Kept a little above the middle, where faces are.
        `crop=${width}:${height}:(iw-${width})/2:(ih-${height})*0.35`,
        'setsar=1',
      )
      .output(outPath, { audio: info.audioCodec === 'aac' ? 'copy' : 'aac' })
      .run();
    return { video: outPath };
  },
});

export const ProgressBarNode = defineNode({
  id: 'reels.progress',
  meta: {
    title: 'Progress Bar',
    category: 'reels',
    icon: 'material-symbols:linear-scale-rounded',
    description: 'Полоса прогресса ролика: зритель видит, что осталось недолго',
  },
  inputs: { video: Port.video({ label: 'Video' }) },
  outputs: { video: Port.video({ label: 'Result' }) },
  params: {
    position: Param.select({
      label: 'Position',
      default: 'top',
      options: [
        { value: 'top', label: 'Top' },
        { value: 'bottom', label: 'Bottom' },
      ],
    }),
    thickness: Param.number({ label: 'Thickness', default: 10, min: 2, max: 60, integer: true, unit: 'px' }),
    color: Param.color({ label: 'Color', default: '#E1306C' }),
  },
  async processing({ inputs, params, ctx }) {
    const { path, info } = inputs.video;
    const duration = info.duration ?? 0;
    const width = even(info.width ?? 1080);
    const outPath = ctx.tempFile('.mp4');
    await ctx
      .ffmpeg()
      .input(path)
      .complexFilter(
        '[0:v]scale=trunc(iw/2)*2:trunc(ih/2)*2[base]',
        `color=c=${ffColor(params.color)}:s=${width}x${even(params.thickness)}:r=${info.fps ?? 30}[bar]`,
        `[base][bar]overlay=x='-W+W*t/${duration.toFixed(3)}':y=${params.position === 'top' ? '0' : 'H-h'}:shortest=1,format=yuv420p[v]`,
      )
      .map('[v]', ...(info.hasAudio ? ['0:a'] : []))
      .output(outPath, { audio: info.audioCodec === 'aac' ? 'copy' : 'aac' })
      .run();
    return { video: outPath };
  },
});
