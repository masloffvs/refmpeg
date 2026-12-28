/** A slow, long zoom towards one spot of the frame. */
import { defineNode, NodeError, Param, Port } from '@remppeg/node-sdk';
import { even } from '../filters.ts';
import { EASINGS } from '../reels/zoom.ts';

export interface PointZoom {
  width: number;
  height: number;
  fps: number;
  /** The spot, in percent of the frame. */
  x: number;
  y: number;
  /** How much closer: 0.4 is 40%. */
  amount: number;
  direction: 'in' | 'out';
  easing: 'smooth' | 'linear' | 'in' | 'out';
  from: number;
  length: number;
  after: 'hold' | 'back' | 'cut';
}

export function zoomLevel({ amount, direction, easing, from, length, after, fps }: PointZoom): string {
  const t = `(on/${fps})`;
  const done = from + length;
  const way = EASINGS[easing].curve(`clip((${t}-${from.toFixed(3)})/${length.toFixed(3)},0,1)`);
  if (direction === 'out') return `(1+${amount.toFixed(3)}*(1-(${way})))`;
  const then = {
    hold: '1',
    cut: `lt(${t},${done.toFixed(3)})`,
    back: `(1-${EASINGS.smooth.curve(`clip((${t}-${done.toFixed(3)})/0.6,0,1)`)})`,
  }[after];
  return `(1+${amount.toFixed(3)}*(${way})*${then})`;
}

/**
 * A `perspective` filter. The window shrinks and slides at once, so that the spot ends up in the
 * middle (as far as the edges of the frame allow) along a smooth path that never leaves the frame.
 */
export function pointZoomFilter(zoom: PointZoom): string {
  const level = zoomLevel(zoom);
  const most = 1 + zoom.amount;
  const edge = (size: number, percent: number, name: 'W' | 'H') => {
    const target = Math.min(size - size / most, Math.max(0, (percent / 100) * size - size / most / 2));
    return `clip(${(target / (1 - 1 / most)).toFixed(2)}*(1-1/${level}),0,${name}-${name}/${level})`;
  };
  const left = edge(zoom.width, zoom.x, 'W');
  const top = edge(zoom.height, zoom.y, 'H');
  const right = `${left}+W/${level}`;
  const bottom = `${top}+H/${level}`;
  const corners = [left, top, right, top, left, bottom, right, bottom];
  const names = ['x0', 'y0', 'x1', 'y1', 'x2', 'y2', 'x3', 'y3'];
  return `perspective=${names.map((name, i) => `${name}='${corners[i]}'`).join(':')}:sense=source:eval=frame:interpolation=cubic`;
}

export const PointZoomNode = defineNode({
  id: 'video.point-zoom',
  meta: {
    title: 'Point Zoom',
    category: 'editing',
    icon: 'material-symbols:zoom-in-map-rounded',
    description: 'Долгий плавный зум в выбранную точку кадра: на весь ролик или на заданное время',
  },
  inputs: { video: Port.video({ label: 'Video' }) },
  outputs: { video: Port.video({ label: 'Result' }) },
  params: {
    point: Param.point({ label: 'Point', default: { x: 50, y: 50 }, sampleFrom: 'video' }),
    zoom: Param.number({ label: 'Zoom', default: 30, min: 5, max: 300, step: 5, integer: true, unit: '%' }),
    direction: Param.select({
      label: 'Direction', default: 'in',
      options: [{ value: 'in', label: 'Наезд' }, { value: 'out', label: 'Отъезд' }],
    }),
    easing: Param.select({
      label: 'Easing', default: 'smooth',
      options: (['smooth', 'linear', 'in', 'out'] as const).map((value) => ({ value, label: EASINGS[value].label })),
    }),
    start: Param.number({ label: 'Start', default: 0, min: 0, max: 3600, step: 0.1, unit: 's', slider: false }),
    duration: Param.number({
      label: 'Duration', default: 0, min: 0, max: 3600, step: 0.5, unit: 's', slider: false,
      description: '0 — до конца ролика',
    }),
    after: Param.select({
      label: 'After the zoom', default: 'hold',
      options: [{ value: 'hold', label: 'Остаться близко' }, { value: 'back', label: 'Плавно вернуться' }, { value: 'cut', label: 'Вернуться склейкой' }],
    }),
  },
  async processing({ inputs, params, ctx }) {
    const { info, path } = inputs.video;
    const total = info.duration ?? 0;
    if (params.start >= total) throw new NodeError(`Ролик длится ${total.toFixed(1)} с: зуму негде начаться`);
    const length = Math.max(0.1, params.duration > 0 ? Math.min(params.duration, total - params.start) : total - params.start);
    const width = even(info.width ?? 1920);
    const height = even(info.height ?? 1080);
    const fps = info.fps ?? 30;
    const outPath = ctx.tempFile('.mp4');
    await ctx
      .ffmpeg()
      .input(path)
      .videoFilter(
        `scale=${width}:${height}`, `fps=${fps}`, 'format=yuv420p',
        pointZoomFilter({
          width, height, fps, x: params.point.x, y: params.point.y, amount: params.zoom / 100,
          direction: params.direction, easing: params.easing, from: params.start, length, after: params.after,
        }),
        'setsar=1',
      )
      .output(outPath, { audio: info.audioCodec === 'aac' ? 'copy' : 'aac' })
      .run();
    return { video: outPath };
  },
});
