import { defineNode, NodeError, Param, Port } from '@remppeg/node-sdk';
import { audioChain, fitFilter } from '../filters.ts';
import { librarySound, SOUNDS, soundGain, soundOptions } from '../sfx/index.ts';
import { loudness } from '../split/index.ts';

/** A sound for a transition: everything but the long noises of a desk. */
const EFFECTS = SOUNDS.filter((sound) => sound.group !== 'desk');

/** The chain that lays a sound over `at` seconds so that its hit lands there. */
export function hitChain(input: number, at: number, hit: number, gain: number): string {
  const start = at - hit;
  const place = start >= 0 ? `adelay=${Math.round(start * 1000)}:all=1` : `atrim=start=${(-start).toFixed(3)},asetpts=PTS-STARTPTS`;
  return `[${input}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,volume=${gain}dB,${place}[fx]`;
}

export const CrossfadeNode = defineNode({
  id: 'video.crossfade',
  meta: {
    title: 'Transition',
    category: 'editing',
    icon: 'material-symbols:transition-fade-rounded',
    description: 'Переход между двумя клипами с перекрытием видео и звука; можно добавить звук перехода',
  },
  inputs: {
    a: Port.video({ label: 'From' }),
    b: Port.video({ label: 'To' }),
    sound: Port.audio({ label: 'Own sound', optional: true }),
  },
  outputs: { video: Port.video({ label: 'Result' }) },
  params: {
    transition: Param.select({
      label: 'Type',
      default: 'fade',
      options: [
        { value: 'fade', label: 'Fade' },
        { value: 'fadeblack', label: 'Through black' },
        { value: 'wipeleft', label: 'Wipe left' },
        { value: 'slideup', label: 'Slide up' },
        { value: 'circleopen', label: 'Circle' },
        { value: 'dissolve', label: 'Dissolve' },
      ],
    }),
    duration: Param.number({ label: 'Duration', default: 1, min: 0.1, max: 5, unit: 's' }),
    sfx: Param.select({
      label: 'Sound from library',
      default: 'none',
      description: 'Ставится так, чтобы его удар пришёлся на середину перехода. Подключённый свой звук важнее',
      options: [{ value: 'none', label: 'Без звука' }, ...soundOptions(EFFECTS)],
    }),
    sfxGain: Param.number({ label: 'Sound gain', default: -6, min: -40, max: 12, step: 0.5, unit: 'dB' }),
    sfxOffset: Param.number({ label: 'Sound shift', default: 0, min: -2000, max: 2000, step: 10, integer: true, unit: 'ms', slider: false }),
  },
  async processing({ inputs, params, ctx }) {
    const lengthA = inputs.a.info.duration ?? 0;
    const lengthB = inputs.b.info.duration ?? 0;
    if (Math.min(lengthA, lengthB) <= params.duration) {
      throw new NodeError('Переход длиннее одного из клипов');
    }
    const { width, height, fps } = inputs.a.info;
    const prepare = `${fitFilter(width ?? 1920, height ?? 1080, 'contain')},fps=${fps ?? 30},settb=AVTB,format=yuv420p`;
    // The sound of the transition: the connected one, or one from the library.
    let effect: { path: string; hit: number; gain: number } | null = null;
    if (inputs.sound) {
      // Its loudest moment is taken for its hit.
      const loudest = (await loudness(ctx, inputs.sound)).reduce((best, level) => (level.power > best.power ? level : best), { at: 0, power: 0 });
      effect = { path: inputs.sound.path, hit: loudest.at + 0.025, gain: params.sfxGain };
    } else if (params.sfx !== 'none') {
      const sound = librarySound(params.sfx);
      effect = { path: await ctx.librarySound(sound.id), hit: sound.hit, gain: soundGain(sound, params.sfxGain) };
    }

    const outPath = ctx.tempFile('.mp4');
    const command = ctx.ffmpeg().input(inputs.a.path).input(inputs.b.path);
    if (effect) {
      const middle = lengthA - params.duration / 2 + params.sfxOffset / 1000;
      command.input(effect.path).complexFilter(
        hitChain(2, middle, effect.hit, effect.gain),
        '[cross][fx]amix=inputs=2:duration=first:normalize=0,alimiter=limit=0.97:level=false:latency=true[a]',
      );
    }
    await command
      .complexFilter(
        `[0:v]${prepare}[va]`,
        `[1:v]${prepare}[vb]`,
        `[va][vb]xfade=transition=${params.transition}:duration=${params.duration}:offset=${(lengthA - params.duration).toFixed(3)}[v]`,
        audioChain(inputs.a, 0, 'aa'),
        audioChain(inputs.b, 1, 'ab'),
        `[aa][ab]acrossfade=d=${params.duration}[${effect ? 'cross' : 'a'}]`,
      )
      .map('[v]', '[a]')
      .expectDuration(lengthA + lengthB - params.duration)
      .output(outPath)
      // Listening to an own sound has already taken the first part of the bar.
      .run({ progress: [inputs.sound ? 15 : 0, 100] });
    return { video: outPath };
  },
});
