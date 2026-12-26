import { defineNode, Param, Port } from '@remppeg/node-sdk';

const STEREO = 'aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo';

/** Where the music is split, and how much of the speech cut each of the five bands takes. */
const SPLITS = '200 500 1500 4000';
const SPEECH_SHARE = [0, 0.5, 1, 1, 0.25];
/**
 * What the compressor listens to: a tone of one level while there is speech, silence otherwise (the gate
 * keeps room noise out). So a quiet phrase ducks as much as a loud one, and the music is back on time.
 */
const KEY = 'agate=threshold=0.02:ratio=20:range=0:attack=5:release=120,volume=60dB,asoftclip=type=hard:threshold=0.25';
/** What is left of a band the compressor works on at that level: 27 dB down, with the settings below. */
const COMPRESSED = 10 ** (-26.6 / 20);

export const VoiceMusicNode = defineNode({
  id: 'audio.voice-music',
  meta: {
    title: 'Voice over Music',
    category: 'audio',
    icon: 'material-symbols:record-voice-over-rounded',
    description: 'Сводит речь с музыкой: пока говорят, музыка тише и приглушена в речевых частотах, в паузах возвращается',
  },
  inputs: {
    voice: Port.audio({ label: 'Voice' }),
    music: Port.audio({ label: 'Music' }),
  },
  outputs: {
    audio: Port.audio({ label: 'Mix' }),
    music: Port.audio({ label: 'Music only' }),
  },
  params: {
    level: Param.number({ label: 'Music level', default: -8, min: -40, max: 6, step: 0.5, unit: 'dB', connectable: true }),
    duck: Param.number({
      label: 'Duck under speech', default: 8, min: 0, max: 30, step: 0.5, unit: 'dB', connectable: true,
      description: 'На сколько тише вся музыка, пока говорят',
    }),
    eq: Param.number({
      label: 'Speech EQ', default: 10, min: 0, max: 24, step: 0.5, unit: 'dB', connectable: true,
      description: 'Дополнительный провал в частотах голоса (500 Гц – 4 кГц), пока говорят',
    }),
    release: Param.number({
      label: 'Release', default: 0.5, min: 0.05, max: 2, step: 0.05, unit: 's',
      description: 'Как плавно музыка возвращается после фразы',
    }),
    lead: Param.number({ label: 'Music before speech', default: 0, min: 0, max: 30, step: 0.5, unit: 's' }),
    tail: Param.number({ label: 'Music after speech', default: 2, min: 0, max: 30, step: 0.5, unit: 's' }),
    loop: Param.boolean({ label: 'Loop music', default: true }),
    leveled: Param.boolean({ label: 'Level the voice', default: true }),
  },
  async processing({ inputs, params, ctx }) {
    const { level, duck, eq, release, lead, tail, loop, leveled } = params;
    const length = lead + (inputs.voice.info.duration ?? 0) + tail;
    const exact = `apad,atrim=duration=${length.toFixed(3)}`;
    const bands = [0, 1, 2, 3, 4];

    const voice = [
      STEREO,
      'highpass=f=70',
      // Makes a quiet and a loud recording behave the same. loudnorm works at 192 kHz.
      ...(leveled ? ['loudnorm=I=-16:TP=-1.5:LRA=11', 'aresample=48000'] : []),
      ...(lead > 0 ? [`adelay=${Math.round(lead * 1000)}:all=1`] : []),
      exact,
    ];
    const ducking = bands.map((i) => {
      // How much of the dry band gives way to the fully ducked one decides the depth exactly.
      const depth = duck + SPEECH_SHARE[i]! * eq;
      const mix = Math.min(1, (1 - 10 ** (-depth / 20)) / (1 - COMPRESSED)).toFixed(4);
      // The compressor's own release is about 0.6 of what the ear hears as the way back.
      return `[m${i}][k${i}]sidechaincompress=threshold=0.01:ratio=20:attack=15:release=${Math.round(release * 600)}:mix=${mix}[d${i}]`;
    });
    const fade = Math.min(tail, 1.5);

    const outPath = ctx.tempFile('.flac');
    const musicPath = ctx.tempFile('.flac');
    // The music comes out on its own first: it is an output too.
    await ctx
      .ffmpeg()
      .input(inputs.voice.path)
      .input(inputs.music.path, ...(loop ? ['-stream_loop', '-1'] : []))
      .complexFilter(
        `[0:a]${voice.join(',')},${KEY},asplit=5${bands.map((i) => `[k${i}]`).join('')}`,
        `[1:a]${STEREO},volume=${level}dB,${exact},acrossover=split=${SPLITS}${bands.map((i) => `[m${i}]`).join('')}`,
        ...ducking,
        `${bands.map((i) => `[d${i}]`).join('')}amix=inputs=5:normalize=0` +
          (fade > 0 ? `,afade=t=out:st=${(length - fade).toFixed(3)}:d=${fade}` : '') +
          '[bed]',
      )
      .map('[bed]')
      .expectDuration(length)
      .output(musicPath)
      .run({ progress: [0, 75] });
    await ctx
      .ffmpeg()
      .input(inputs.voice.path)
      .input(musicPath)
      .complexFilter(
        `[0:a]${voice.join(',')}[voice]`,
        '[voice][1:a]amix=inputs=2:duration=first:normalize=0,alimiter=limit=0.97[mix]',
      )
      .map('[mix]')
      .expectDuration(length)
      .output(outPath)
      .run({ progress: [75, 100] });
    return { audio: outPath, music: musicPath };
  },
});
