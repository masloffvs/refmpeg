/** An advertising banner that comes onto a video from an edge, stays and leaves. */
import { defineNode, NodeError, Param, Port, type MediaFile } from '@remppeg/node-sdk';
import { EVEN } from '../filters.ts';
import { EASINGS } from '../reels/zoom.ts';

export interface Banner {
  position: 'top' | 'bottom';
  animation: 'slide' | 'bounce' | 'back' | 'pop' | 'fade' | 'none';
  idle: 'none' | 'pulse' | 'float';
  /** When it appears and when it is gone, s. */
  from: number;
  to: number;
  /** How long it takes to come and to go, s. */
  speed: number;
  /** Its width and its distance from the edge, in pixels of the video. */
  width: number;
  margin: number;
  fps: number;
}

/**
 * The chain that dresses the banner in `[1:v]` and the overlay that puts it on `[0:v]`. Sizes and
 * transparency change in the first, the place in the second, both by the time of the video.
 */
export function bannerChains(banner: Banner): string[] {
  const { position, animation, idle, from, to, speed, width, margin, fps } = banner;
  const t = (value: number) => value.toFixed(3);
  const came = `clip((t-${t(from)})/${t(speed)},0,1)`;
  const going = `clip((${t(to)}-t)/${t(speed)},0,1)`;
  const curve = { slide: EASINGS.out, bounce: EASINGS.bounce, back: EASINGS.back, pop: EASINGS.back }[animation as 'slide'];

  const size: string[] = [];
  if (animation === 'pop') size.push(`max(0.02,(${curve.curve(came)})*${going})`);
  if (idle === 'pulse') size.push(`(1+0.04*sin(2*PI*1.2*(t-${t(from)})))`);
  const chain = [`setpts=PTS-STARTPTS+${t(from)}/TB`, `fps=${fps}`, 'format=rgba', `scale=${width}:-2`];
  if (size.length) chain.push(`scale=w='max(2,trunc(iw*${size.join('*')}/2)*2)':h=-2:eval=frame`);
  if (animation === 'fade') {
    chain.push(`fade=t=in:st=${t(from)}:d=${t(speed)}:alpha=1`, `fade=t=out:st=${t(to - speed)}:d=${t(speed)}:alpha=1`);
  }

  const float = idle === 'float' ? `+h*0.06*sin(2*PI*0.8*(t-${t(from)}))` : '';
  const rest = position === 'top' ? `${margin}${float}` : `H-h-${margin}${float}`;
  // A banner that slides comes from beyond its edge and goes back the way it came.
  const moves = animation === 'slide' || animation === 'bounce' || animation === 'back';
  const shown = moves ? `if(lt(t,${t(from + speed)}),${curve.curve(came)},${EASINGS.smooth.curve(going)})` : '1';
  const away = position === 'top' ? `-(h+${margin})` : `(h+${margin})`;
  const y = moves ? `${rest}+${away}*(1-(${shown}))` : rest;

  return [
    `[1:v]${chain.join(',')}[banner]`,
    `[0:v][banner]overlay=x=(W-w)/2:y='${y}':eval=frame:eof_action=pass:format=auto:enable='between(t,${t(from)},${t(to)})',${EVEN}[v]`,
  ];
}

/** How to read a banner: a still is repeated, a clip loops, and VP8 and VP9 keep transparency only so. */
export function bannerInput(file: MediaFile, fps: number): string[] {
  if (file.info.format === 'gif') return ['-ignore_loop', '0'];
  if (file.kind === 'image') return ['-framerate', String(fps), '-loop', '1'];
  const decoder = { vp9: ['-c:v', 'libvpx-vp9'], vp8: ['-c:v', 'libvpx'] }[file.info.videoCodec ?? ''] ?? [];
  return [...decoder, '-stream_loop', '-1'];
}

export const BannerNode = defineNode({
  id: 'composite.banner',
  meta: {
    title: 'Ad Banner',
    category: 'composite',
    icon: 'material-symbols:ad-units-outline-rounded',
    description: 'Прозрачный рекламный баннер (картинка или видео), который выезжает сверху или снизу',
  },
  inputs: {
    video: Port.video({ label: 'Video' }),
    banner: Port.video({ label: 'Banner', accepts: ['image'] }),
  },
  outputs: { video: Port.video({ label: 'Result' }) },
  params: {
    position: Param.select({
      label: 'Edge', default: 'bottom',
      options: [{ value: 'bottom', label: 'Снизу' }, { value: 'top', label: 'Сверху' }],
    }),
    animation: Param.select({
      label: 'Animation', default: 'back',
      options: [
        { value: 'slide', label: 'Выезжает' },
        { value: 'back', label: 'Выезжает с перелётом' },
        { value: 'bounce', label: 'С отскоком' },
        { value: 'pop', label: 'Выпрыгивает' },
        { value: 'fade', label: 'Проявляется' },
        { value: 'none', label: 'Без анимации' },
      ],
    }),
    idle: Param.select({
      label: 'While shown', default: 'none',
      options: [{ value: 'none', label: 'Стоит' }, { value: 'pulse', label: 'Пульсирует' }, { value: 'float', label: 'Покачивается' }],
    }),
    at: Param.number({ label: 'Show from', default: 1, min: 0, max: 3600, step: 0.1, unit: 's', slider: false }),
    duration: Param.number({ label: 'Stay', default: 5, min: 0, max: 3600, step: 0.5, unit: 's', slider: false, description: '0 — до конца ролика' }),
    speed: Param.number({ label: 'Animation length', default: 0.5, min: 0.1, max: 3, step: 0.05, unit: 's' }),
    width: Param.number({ label: 'Width', default: 90, min: 10, max: 100, step: 1, integer: true, unit: '%' }),
    margin: Param.number({
      label: 'Margin', default: 12, min: 0, max: 45, step: 1, unit: '%',
      description: 'От края, в процентах высоты. Instagram закрывает около 11% сверху и 22% снизу',
    }),
  },
  async processing({ inputs, params, ctx }) {
    const { video, banner } = inputs;
    const length = video.info.duration ?? 0;
    if (params.at >= length) throw new NodeError(`Ролик длится ${length.toFixed(1)} с: баннер не успеет появиться`);
    const to = params.duration > 0 ? Math.min(length, params.at + params.duration) : length;
    const fps = video.info.fps ?? 30;
    const outPath = ctx.tempFile('.mp4');
    await ctx
      .ffmpeg()
      .input(video.path)
      .input(banner.path, ...bannerInput(banner, fps))
      .complexFilter(...bannerChains({
        position: params.position, animation: params.animation, idle: params.idle,
        from: params.at, to, speed: Math.min(params.speed, (to - params.at) / 2), fps,
        width: Math.max(2, Math.round(((video.info.width ?? 1080) * params.width) / 200) * 2),
        margin: Math.round(((video.info.height ?? 1920) * params.margin) / 100),
      }))
      .map('[v]', '0:a?')
      .setDuration(length)
      .output(outPath, { audio: video.info.audioCodec === 'aac' ? 'copy' : 'aac' })
      .run();
    return { video: outPath };
  },
});
