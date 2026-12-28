import { defineNode, inSequence, NodeError, Param, Port, type MediaFile } from '@remppeg/node-sdk';
import { even } from '../filters.ts';
import { join, piece, type Frame } from './pieces.ts';

const MAX_SECONDS = 600;
const TRANSITIONS = ['fade', 'dissolve', 'fadeblack', 'wipeleft', 'slideup', 'circleopen', 'zoomin'] as const;

export const sizeParam = Param.select({
  label: 'Size',
  default: 'first',
  options: [
    { value: 'first', label: 'Как первый клип' },
    { value: '1080x1920', label: '1080 × 1920' },
    { value: '1920x1080', label: '1920 × 1080' },
    { value: '1080x1080', label: '1080 × 1080' },
  ],
});
export const fitParam = Param.select({
  label: 'Fit',
  default: 'cover',
  options: [
    { value: 'cover', label: 'Cover' },
    { value: 'contain', label: 'Contain' },
  ],
});

export function frameOf(first: MediaFile, size: string, fit: 'cover' | 'contain'): Frame {
  const [width, height] = size === 'first' ? [first.info.width ?? 1920, first.info.height ?? 1080] : size.split('x').map(Number);
  return { width: even(width!), height: even(height!), fps: first.info.fps ?? 30, fit };
}

/** "3 1 2" puts the third clip first. Clips that are not named follow in their own order. */
export function reorder<T>(clips: readonly T[], order: string): T[] {
  const named = [...new Set((order.match(/\d+/g) ?? []).map(Number))];
  const wrong = named.find((n) => n < 1 || n > clips.length);
  if (wrong !== undefined) throw new NodeError(`Клипа номер ${wrong} нет: подключено ${clips.length}`);
  return [...named.map((n) => clips[n - 1]!), ...clips.filter((_, i) => !named.includes(i + 1))];
}

/** What of each clip is shown alone and what melts into the next one, in frames. */
export function layout(frames: readonly number[], overlap: number) {
  return frames.map((total, i) => {
    const before = i > 0 ? overlap : 0;
    const after = i < frames.length - 1 ? overlap : 0;
    return { from: before, body: total - before - after, tail: after };
  });
}

export const MontageNode = defineNode({
  id: 'video.montage',
  meta: {
    title: 'Montage',
    category: 'editing',
    icon: 'material-symbols:movie-edit-outline-rounded',
    description: 'Монтирует клипы по порядку в один ролик: переходы между ними и музыка снизу',
  },
  inputs: {
    ...Port.sequence('video', { label: 'Clip' }),
    music: Port.audio({ label: 'Music', optional: true }),
  },
  outputs: { video: Port.video({ label: 'Result' }) },
  params: {
    order: Param.text({ label: 'Order', default: '', placeholder: 'например: 3 1 2' }),
    seconds: Param.number({
      label: 'At most per clip', default: 0, min: 0, max: 60, step: 0.5, unit: 's',
      description: '0 — клипы целиком',
    }),
    transition: Param.select({
      label: 'Transition',
      default: 'fade',
      options: [
        { value: 'none', label: 'Встык' },
        { value: 'mix', label: 'Разные по очереди' },
        { value: 'fade', label: 'Fade' },
        { value: 'dissolve', label: 'Dissolve' },
        { value: 'fadeblack', label: 'Through black' },
        { value: 'wipeleft', label: 'Wipe left' },
        { value: 'slideup', label: 'Slide up' },
        { value: 'circleopen', label: 'Circle' },
        { value: 'zoomin', label: 'Zoom in' },
      ],
    }),
    duration: Param.number({ label: 'Transition length', default: 0.5, min: 0.1, max: 3, step: 0.1, unit: 's' }),
    size: sizeParam,
    fit: fitParam,
    musicGain: Param.number({ label: 'Music gain', default: -12, min: -40, max: 6, step: 0.5, unit: 'dB' }),
    clipSound: Param.boolean({ label: 'Keep sound of clips', default: true }),
    duck: Param.boolean({ label: 'Music steps back for speech', default: true }),
  },
  async processing({ inputs, params, ctx }) {
    const { music, order, transition } = { music: inputs.music, order: params.order, transition: params.transition };
    const clips = reorder(inSequence<MediaFile>(inputs as never), order);
    const frame = frameOf(clips[0]!, params.size, params.fit);
    const overlap = transition === 'none' ? 0 : Math.max(1, Math.round(params.duration * frame.fps));
    const frames = clips.map((clip) => {
      const length = clip.info.duration ?? 0;
      return Math.round((params.seconds > 0 ? Math.min(length, params.seconds) : length) * frame.fps);
    });
    const parts = layout(frames, overlap);
    const short = parts.findIndex((part) => part.body < 1);
    if (short >= 0) throw new NodeError(`Клип ${short + 1} короче переходов вокруг него`);
    const total = (frames.reduce((a, b) => a + b, 0) - overlap * (clips.length - 1)) / frame.fps;
    if (total > MAX_SECONDS) throw new NodeError('Ролик выходит длиннее 10 минут');

    const files: string[] = [];
    // Each piece and each transition takes its share of the bar by its length.
    let done = 0;
    const share = (count: number): [number, number] => {
      const from = done;
      done += count;
      const all = frames.reduce((a, b) => a + b, 0);
      return [(90 * from) / all, (90 * done) / all];
    };
    let tail: string | null = null;
    for (const [i, clip] of clips.entries()) {
      const { from, body, tail: after } = parts[i]!;
      if (tail) {
        const head = await piece(ctx, clip, { ...frame, from: 0, frames: overlap, progress: share(0) });
        const melted = ctx.tempFile('.mov');
        const kind = transition === 'mix' ? TRANSITIONS[(i - 1) % TRANSITIONS.length] : transition;
        const seconds = (overlap / frame.fps).toFixed(5);
        await ctx
          .ffmpeg()
          .input(tail)
          .input(head)
          .complexFilter(
            `[0:v]settb=AVTB[x];[1:v]settb=AVTB[y];[x][y]xfade=transition=${kind}:duration=${seconds}:offset=0,`
              + `trim=end_frame=${overlap},format=yuv420p[v]`,
            // Not `acrossfade`: it gives nothing when a sound is exactly as long as the fade.
            `[0:a]afade=t=out:d=${seconds}[out];[1:a]afade=t=in:d=${seconds}[in];[out][in]amix=inputs=2:duration=first:normalize=0[a]`,
          )
          .map('[v]', '[a]')
          .output(melted, { video: 'h264', audio: 'pcm' })
          .run({ progress: share(0) });
        files.push(melted);
      }
      files.push(await piece(ctx, clip, { ...frame, from: from / frame.fps, frames: body, progress: share(body + from) }));
      tail = after
        ? await piece(ctx, clip, { ...frame, from: (from + body) / frame.fps, frames: after, progress: share(after) })
        : null;
    }
    const video = await join(
      ctx, files, total,
      music ? { file: music, from: 0, gain: params.musicGain, keep: params.clipSound, duck: params.duck } : null,
      [90, 100],
    );
    return { video };
  },
});
