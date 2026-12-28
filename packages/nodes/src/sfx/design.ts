import { defineNode, NodeError, Param, Port } from '@remppeg/node-sdk';
import { frameChanges, shotCuts } from '../analysis/changes.ts';
import { hitChain } from '../editing/transition-sound.ts';
import { audioChain } from '../filters.ts';
import { librarySound, soundGain } from './index.ts';

const MAX_SOUNDS = 40;
const MAX_SECONDS = 600;

/** Taken in turns, so that the same swoosh is not heard twice in a row. */
const SETS = {
  cut: ['fast-whoosh', 'whoosh-short-2', 'simple-whoosh-1', 'simple-whoosh-2'],
  hit: ['deep-hit', 'sub-drop-2', 'deep-hit-3'],
  riser: ['riser-3'],
  click: ['1-click-mouse'],
} as const;
export type Kind = keyof typeof SETS;

export interface Placement {
  at: number;
  kind: Kind;
  sound: string;
}

/** Seconds typed by hand or sent by another node; what is not a second of the video is left out. */
export const seconds = (text: string, duration: number) =>
  text.split(/[\s,;]+/).filter(Boolean).map(Number).filter((time) => Number.isFinite(time) && time >= 0 && time < duration);

/**
 * Which sound goes where. A moment gets a riser that leads up to it and a hit on it; a cut next to
 * a moment stays quiet, or two sounds would fight.
 */
export function placements(cuts: readonly number[], moments: readonly number[], clicks: readonly number[], riser: boolean): Placement[] {
  const found: { at: number; kind: Kind }[] = [
    ...moments.flatMap((at) => [{ at, kind: 'hit' as const }, ...(riser && at >= 1 ? [{ at, kind: 'riser' as const }] : [])]),
    ...cuts.filter((cut) => moments.every((moment) => Math.abs(moment - cut) > 0.5)).map((at) => ({ at, kind: 'cut' as const })),
    ...clicks.map((at) => ({ at, kind: 'click' as const })),
  ];
  const used: Record<Kind, number> = { cut: 0, hit: 0, riser: 0, click: 0 };
  return found
    .sort((a, b) => a.at - b.at)
    .map(({ at, kind }) => ({ at, kind, sound: SETS[kind][used[kind]++ % SETS[kind].length]! }));
}

export const SoundDesignNode = defineNode({
  id: 'audio.sound-design',
  meta: {
    title: 'Auto Sound Design',
    category: 'audio',
    icon: 'material-symbols:graphic-eq-rounded',
    description: 'Сам расставляет звуки из библиотеки: вжухи на склейках, нарастание и удар на важных секундах, щелчки',
  },
  inputs: { video: Port.video({ label: 'Video' }) },
  outputs: {
    video: Port.video({ label: 'Result' }),
    sounds: Port.number({ label: 'Sounds' }),
    report: Port.string({ label: 'Where' }),
  },
  params: {
    cuts: Param.boolean({ label: 'Whoosh on cuts', default: true }),
    moments: Param.text({
      label: 'Hits at, seconds', default: '', connectable: true, placeholder: '2.5, 8',
      description: 'Сюда можно подключить выход Moments у Smart Zoom',
    }),
    riser: Param.boolean({ label: 'Riser before a hit', default: true }),
    clicks: Param.text({ label: 'Clicks at, seconds', default: '', connectable: true, placeholder: '1, 4' }),
    gain: Param.number({ label: 'Sound gain', default: -8, min: -40, max: 6, step: 0.5, unit: 'dB' }),
  },
  async processing({ inputs, params, ctx }) {
    const { video } = inputs;
    const duration = video.info.duration ?? 0;
    if (duration > MAX_SECONDS + 0.5) throw new NodeError('Видео длиннее 10 минут');
    const cuts = params.cuts ? shotCuts(await frameChanges(ctx, video, [0, 40])) : [];
    const list = placements(cuts, seconds(params.moments, duration), seconds(params.clicks, duration), params.riser);
    if (list.length === 0) return { video: video.path, sounds: 0, report: 'Ставить звуки некуда: склеек и секунд не нашлось' };
    if (list.length > MAX_SOUNDS) throw new NodeError(`Звуков выходит ${list.length}, а можно не больше ${MAX_SOUNDS}`);

    const command = ctx.ffmpeg().input(video.path);
    const chains = [audioChain(video, 0, 'base')];
    for (const [i, { at, sound }] of list.entries()) {
      const found = librarySound(sound);
      command.input(await ctx.librarySound(found.id));
      chains.push(hitChain(i + 1, at, found.hit, soundGain(found, params.gain), `s${i}`));
    }
    chains.push(
      `[base]${list.map((_, i) => `[s${i}]`).join('')}amix=inputs=${list.length + 1}:duration=first:normalize=0,`
        + 'alimiter=limit=0.97:level=false:latency=true[a]',
    );
    const outPath = ctx.tempFile('.mp4');
    await command
      .complexFilter(...chains)
      .map('0:v:0', '[a]')
      .expectDuration(duration)
      .output(outPath, { video: video.info.videoCodec === 'h264' ? 'copy' : 'h264', audio: 'aac' })
      .run({ progress: [40, 100] });
    return {
      video: outPath,
      sounds: list.length,
      report: list.map(({ at, sound }) => `${at.toFixed(2)} с — ${librarySound(sound).label}`).join('\n'),
    };
  },
});
