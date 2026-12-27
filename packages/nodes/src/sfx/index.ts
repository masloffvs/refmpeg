import { defineNode, NodeError, Param, Port } from '@remppeg/node-sdk';
import { GROUPS, SOUNDS, type Sound } from './library.ts';

export * from './library.ts';

/** Library sounds come at very different levels: they are all brought to this peak first. */
const PEAK = -3;

export const soundOptions = (sounds: readonly Sound[] = SOUNDS) =>
  sounds.map((sound) => ({ value: sound.id, label: `${GROUPS[sound.group]} · ${sound.label}` }));

export function librarySound(id: string): Sound {
  const sound = SOUNDS.find((candidate) => candidate.id === id);
  if (!sound) throw new NodeError('Такого звука в библиотеке нет');
  return sound;
}

/** The decibels that bring a sound to the common level, plus what was asked for. */
export const soundGain = (sound: Sound, gain: number) => Number((PEAK - sound.peak + gain).toFixed(1));

export const SoundLibraryNode = defineNode({
  id: 'source.sfx',
  meta: {
    title: 'Sound Library',
    category: 'source',
    icon: 'material-symbols:library-music-rounded',
    description: 'Готовые звуки для монтажа: вжухи, удары, нарастания, глитчи, затворы камер и клавиатуры',
  },
  inputs: {},
  outputs: { audio: Port.audio({ label: 'Sound' }), hit: Port.number({ label: 'Hit at, s' }) },
  params: {
    sound: Param.select({ label: 'Sound', default: 'deep-whoosh-1', options: soundOptions() }),
    gain: Param.number({ label: 'Gain', default: 0, min: -40, max: 12, step: 0.5, unit: 'dB' }),
  },
  async processing({ params, ctx }) {
    const sound = librarySound(params.sound);
    const outPath = ctx.tempFile('.flac');
    await ctx
      .ffmpeg()
      .input(await ctx.librarySound(sound.id))
      .audioFilter(
        'aresample=48000', 'aformat=sample_fmts=s16:channel_layouts=stereo',
        `volume=${soundGain(sound, params.gain)}dB`,
      )
      .expectDuration(sound.duration)
      .output(outPath)
      .run();
    return { audio: outPath, hit: sound.hit };
  },
});
