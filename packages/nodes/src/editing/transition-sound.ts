import { Param, type ProcessingContext } from '@remppeg/node-sdk';
import { librarySound, SOUNDS, soundGain, soundOptions } from '../sfx/index.ts';
import { loudness } from '../split/index.ts';

/** A sound for a transition: everything but the long noises of a desk. */
const EFFECTS = SOUNDS.filter((sound) => sound.group !== 'desk');

export const soundParams = {
  sfx: Param.select({
    label: 'Sound from library',
    default: 'none',
    description: 'Ставится так, чтобы его удар пришёлся на середину перехода. Подключённый свой звук важнее',
    options: [{ value: 'none', label: 'Без звука' }, ...soundOptions(EFFECTS)],
  }),
  sfxGain: Param.number({ label: 'Sound gain', default: -6, min: -40, max: 12, step: 0.5, unit: 'dB' }),
  sfxOffset: Param.number({ label: 'Sound shift', default: 0, min: -2000, max: 2000, step: 10, integer: true, unit: 'ms', slider: false }),
};

export interface Effect {
  path: string;
  hit: number;
  gain: number;
}

/** The sound of a transition: the connected one, or one from the library. */
export async function transitionSound(
  ctx: ProcessingContext,
  own: Parameters<typeof loudness>[1] | undefined,
  params: { sfx: string; sfxGain: number },
): Promise<Effect | null> {
  if (own) {
    // Its loudest moment is taken for its hit.
    const loudest = (await loudness(ctx, own)).reduce((best, level) => (level.power > best.power ? level : best), { at: 0, power: 0 });
    return { path: own.path, hit: loudest.at + 0.025, gain: params.sfxGain };
  }
  if (params.sfx === 'none') return null;
  const sound = librarySound(params.sfx);
  return { path: await ctx.librarySound(sound.id), hit: sound.hit, gain: soundGain(sound, params.sfxGain) };
}

/** The chain that lays a sound over `at` seconds so that its hit lands there. */
export function hitChain(input: number, at: number, hit: number, gain: number, label = 'fx'): string {
  const start = at - hit;
  const place = start >= 0 ? `adelay=${Math.round(start * 1000)}:all=1` : `atrim=start=${(-start).toFixed(3)},asetpts=PTS-STARTPTS`;
  return `[${input}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,volume=${gain}dB,${place}[${label}]`;
}

/** Lays the effect from input `input` over `[from]`, giving `[a]`. */
export const soundChains = (effect: Effect, input: number, at: number, from: string) => [
  hitChain(input, at, effect.hit, effect.gain),
  `[${from}][fx]amix=inputs=2:duration=first:normalize=0,alimiter=limit=0.97:level=false:latency=true[a]`,
];
