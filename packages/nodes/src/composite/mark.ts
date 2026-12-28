/**
 * Marks drawn over a video: a pencil that underlines and a cursor that clicks. The ML service draws
 * them on nothing, frame by frame, and they are laid over the video here, with their sounds.
 */
import { defineNode, NodeError, Param, Port, type MediaFile, type ProcessingContext } from '@remppeg/node-sdk';
import { audioChain, even, EVEN } from '../filters.ts';

interface Sound {
  /** A `lavfi` source and where in the video it is heard. */
  source: string;
  at: number;
}

export function markChains(video: MediaFile, start: number, to: number, sounds: readonly Sound[]): string[] {
  const chains = [
    `[1:v]setpts=PTS-STARTPTS+${start.toFixed(3)}/TB[mark]`,
    // The last drawn frame stays on for as long as the mark does.
    `[0:v][mark]overlay=0:0:eof_action=repeat:format=auto:enable='between(t,${start.toFixed(3)},${to.toFixed(3)})',${EVEN}[v]`,
  ];
  if (sounds.length === 0) return chains;
  chains.push(audioChain(video, 0, 'base'));
  sounds.forEach(({ at }, i) =>
    chains.push(`[${i + 2}:a]aformat=sample_fmts=fltp:channel_layouts=stereo,adelay=${Math.round(at * 1000)}:all=1[s${i}]`));
  chains.push(
    `[base]${sounds.map((_, i) => `[s${i}]`).join('')}amix=inputs=${sounds.length + 1}:duration=first:normalize=0,`
      + 'alimiter=limit=0.97:level=false:latency=true[a]',
  );
  return chains;
}

/** When a mark that appears at `from` is gone. */
const until = (length: number, from: number, stay: number) => (stay > 0 ? Math.min(length, from + stay) : length);

async function drawOver(
  ctx: ProcessingContext,
  video: MediaFile,
  options: Record<string, unknown>,
  { start, to, sounds }: { start: number; to: number; sounds: Sound[] },
) {
  const width = even(video.info.width ?? 1080);
  const height = even(video.info.height ?? 1920);
  const fps = Math.min(60, video.info.fps ?? 30);
  const drawn = await ctx.ml({ task: 'mark', inputs: {}, options: { ...options, width, height, fps } });
  const outPath = ctx.tempFile('.mp4');
  const command = ctx.ffmpeg().input(video.path).input(drawn.video!);
  for (const sound of sounds) command.generate(sound.source);
  command.complexFilter(...markChains(video, start, to, sounds));
  command.map('[v]', sounds.length > 0 ? '[a]' : '0:a?');
  await command
    .setDuration(video.info.duration ?? to)
    .output(outPath, { audio: sounds.length === 0 && video.info.audioCodec === 'aac' ? 'copy' : 'aac' })
    .run({ progress: [50, 100] });
  return outPath;
}

const length = (video: MediaFile, at: number) => {
  const total = video.info.duration ?? 0;
  if (at >= total) throw new NodeError(`Ролик длится ${total.toFixed(1)} с: пометке негде появиться`);
  return total;
};

/** Graphite on paper: hiss that trembles as the hand moves. */
const scratch = (seconds: number) =>
  `anoisesrc=r=48000:c=pink:a=0.6:d=${seconds.toFixed(3)},highpass=f=1800,lowpass=f=7000,tremolo=f=13:d=0.7,`
  + `afade=t=in:d=0.04,afade=t=out:st=${Math.max(0, seconds - 0.08).toFixed(3)}:d=0.08`;
/** The short dry tick of a mouse button. */
const TICK = "aevalsrc='0.5*(random(0)*2-1)*exp(-900*t)+0.35*sin(2*PI*2300*t)*exp(-250*t)':s=48000:d=0.05";

export const PencilNode = defineNode({
  id: 'composite.pencil',
  meta: {
    title: 'Pencil Underline',
    category: 'composite',
    icon: 'material-symbols:draw-rounded',
    description: 'Карандаш на глазах подчёркивает, обводит или выделяет то, на что надо посмотреть',
  },
  inputs: { video: Port.video({ label: 'Video' }) },
  outputs: { video: Port.video({ label: 'Result' }) },
  params: {
    from: Param.point({ label: 'From', default: { x: 25, y: 60 }, sampleFrom: 'video', partner: 'to' }),
    to: Param.point({ label: 'To', default: { x: 75, y: 60 }, sampleFrom: 'video', partner: 'from' }),
    mark: Param.select({
      label: 'Mark', default: 'underline',
      options: [
        { value: 'underline', label: 'Подчеркнуть' },
        { value: 'double', label: 'Дважды' },
        { value: 'circle', label: 'Обвести (точки — углы)' },
        { value: 'marker', label: 'Маркером' },
      ],
    }),
    color: Param.color({ label: 'Color', default: '#FF3B30' }),
    thickness: Param.number({ label: 'Thickness', default: 1, min: 0.3, max: 5, step: 0.1, unit: '%' }),
    at: Param.number({ label: 'Draw at', default: 1, min: 0, max: 3600, step: 0.1, unit: 's', slider: false }),
    draw: Param.number({ label: 'Drawing takes', default: 0.7, min: 0.2, max: 5, step: 0.1, unit: 's' }),
    stay: Param.number({ label: 'Stay', default: 0, min: 0, max: 3600, step: 0.5, unit: 's', slider: false, description: '0 — до конца ролика' }),
    pencil: Param.boolean({ label: 'Show the pencil', default: true }),
    sound: Param.boolean({ label: 'Scratch sound', default: true }),
  },
  async processing({ inputs, params, ctx }) {
    const total = length(inputs.video, params.at);
    const video = await drawOver(
      ctx, inputs.video,
      { kind: 'pencil', from: params.from, to: params.to, mark: params.mark, color: params.color, thickness: params.thickness, draw: params.draw, pencil: params.pencil },
      { start: params.at, to: until(total, params.at, params.stay), sounds: params.sound ? [{ source: scratch(params.draw), at: params.at }] : [] },
    );
    return { video };
  },
});

export const ClickNode = defineNode({
  id: 'composite.click',
  meta: {
    title: 'Cursor Click',
    category: 'composite',
    icon: 'material-symbols:ads-click-rounded',
    description: 'Курсор подлетает к точке и щёлкает по ней, с волной и звуком щелчка',
  },
  inputs: { video: Port.video({ label: 'Video' }) },
  outputs: { video: Port.video({ label: 'Result' }) },
  params: {
    point: Param.point({ label: 'Point', default: { x: 50, y: 50 }, sampleFrom: 'video' }),
    at: Param.number({ label: 'Click at', default: 1, min: 0, max: 3600, step: 0.1, unit: 's', slider: false }),
    cursor: Param.select({
      label: 'Cursor', default: 'arrow',
      options: [{ value: 'arrow', label: 'Стрелка' }, { value: 'hand', label: 'Рука' }],
    }),
    size: Param.number({ label: 'Size', default: 9, min: 3, max: 30, step: 1, integer: true, unit: '%' }),
    color: Param.color({ label: 'Ripple color', default: '#FFFFFF' }),
    double: Param.boolean({ label: 'Double click', default: false }),
    stay: Param.number({ label: 'Stay after', default: 1.5, min: 0, max: 3600, step: 0.5, unit: 's', slider: false, description: '0 — до конца ролика' }),
    sound: Param.boolean({ label: 'Click sound', default: true }),
  },
  async processing({ inputs, params, ctx }) {
    const total = length(inputs.video, params.at);
    // The cursor sets off early enough to arrive by the click.
    const fly = Math.min(0.7, params.at);
    const clicks = params.double ? [params.at, params.at + 0.22] : [params.at];
    const video = await drawOver(
      ctx, inputs.video,
      { kind: 'click', point: params.point, cursor: params.cursor, size: params.size, color: params.color, fly, double: params.double },
      {
        start: params.at - fly,
        to: until(total, params.at, params.stay),
        sounds: params.sound ? clicks.map((at) => ({ source: TICK, at })) : [],
      },
    );
    return { video };
  },
});
