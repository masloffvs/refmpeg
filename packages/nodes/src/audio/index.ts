import { defineNode, inSequence, Param, Port } from '@remppeg/node-sdk';
import { audioChain } from '../filters.ts';

const STEREO = 'aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo';

export const VolumeNode = defineNode({
  id: 'audio.volume',
  meta: {
    title: 'Volume',
    category: 'audio',
    icon: 'material-symbols:volume-up-rounded',
    description: 'Громкость и плавные вход и выход звука',
  },
  inputs: { audio: Port.audio({ label: 'Source' }) },
  outputs: { audio: Port.audio({ label: 'Result' }) },
  params: {
    gain: Param.number({
      label: 'Gain', default: 0, min: -40, max: 20, step: 0.5, unit: 'dB', connectable: true,
    }),
    fadeIn: Param.number({ label: 'Fade in', default: 0, min: 0, max: 10, unit: 's' }),
    fadeOut: Param.number({ label: 'Fade out', default: 0, min: 0, max: 10, unit: 's' }),
  },
  async processing({ inputs, params, ctx }) {
    const duration = inputs.audio.info.duration ?? 0;
    const filters = [`volume=${params.gain}dB`];
    if (params.fadeIn > 0) filters.push(`afade=t=in:st=0:d=${params.fadeIn}`);
    if (params.fadeOut > 0) {
      const start = Math.max(0, duration - params.fadeOut).toFixed(3);
      filters.push(`afade=t=out:st=${start}:d=${params.fadeOut}`);
    }
    const outPath = ctx.tempFile('.flac');
    await ctx.ffmpeg().input(inputs.audio.path).audioFilter(...filters).output(outPath).run();
    return { audio: outPath };
  },
});

export const LoudnessNode = defineNode({
  id: 'audio.loudness',
  meta: {
    title: 'Normalize Loudness',
    category: 'audio',
    icon: 'material-symbols:equalizer-rounded',
    description: 'Приводит громкость к целевому уровню по стандарту EBU R128',
  },
  inputs: { audio: Port.audio({ label: 'Source' }) },
  outputs: { audio: Port.audio({ label: 'Normalized' }) },
  params: {
    target: Param.number({
      label: 'Target', default: -14, min: -31, max: -6, step: 0.5, unit: 'LUFS',
      description: '−14 для стримингов, −23 для эфира',
    }),
  },
  async processing({ inputs, params, ctx }) {
    const outPath = ctx.tempFile('.flac');
    await ctx
      .ffmpeg()
      .input(inputs.audio.path)
      .audioFilter(`loudnorm=I=${params.target}:TP=-1.5:LRA=11`, 'aresample=48000')
      .output(outPath)
      .run();
    return { audio: outPath };
  },
});

export const AudioSequenceNode = defineNode({
  id: 'audio.sequence',
  meta: {
    title: 'Audio Sequence',
    category: 'audio',
    icon: 'material-symbols:queue-music-rounded',
    description: 'Склеивает аудио последовательно, одно за другим, в одну дорожку',
  },
  inputs: Port.sequence('audio', { label: 'Track' }),
  outputs: { audio: Port.audio({ label: 'Joined' }) },
  params: {},
  async processing({ inputs, ctx }) {
    const tracks = inSequence(inputs);
    const outPath = ctx.tempFile('.flac');
    const command = ctx.ffmpeg();
    tracks.forEach((track, i) => command.input(track.path).complexFilter(audioChain(track, i, `a${i}`)));
    await command
      .complexFilter(`${tracks.map((_, i) => `[a${i}]`).join('')}concat=n=${tracks.length}:v=0:a=1[a]`)
      .map('[a]')
      .expectDuration(tracks.reduce((sum, track) => sum + (track.info.duration ?? 0), 0))
      .output(outPath)
      .run();
    return { audio: outPath };
  },
});

export const MixNode = defineNode({
  id: 'audio.mix',
  meta: {
    title: 'Mix Audio',
    category: 'audio',
    icon: 'material-symbols:instant-mix-rounded',
    description: 'Сводит две дорожки в одну',
  },
  inputs: {
    a: Port.audio({ label: 'Track A' }),
    b: Port.audio({ label: 'Track B' }),
  },
  outputs: { audio: Port.audio({ label: 'Mix' }) },
  params: {
    gainA: Param.number({ label: 'Gain A', default: 0, min: -40, max: 12, step: 0.5, unit: 'dB' }),
    gainB: Param.number({ label: 'Gain B', default: -8, min: -40, max: 12, step: 0.5, unit: 'dB' }),
    length: Param.select({
      label: 'Length',
      default: 'longest',
      options: [
        { value: 'longest', label: 'Longest' },
        { value: 'first', label: 'Track A' },
        { value: 'shortest', label: 'Shortest' },
      ],
    }),
  },
  async processing({ inputs, params, ctx }) {
    const outPath = ctx.tempFile('.flac');
    await ctx
      .ffmpeg()
      .input(inputs.a.path)
      .input(inputs.b.path)
      .complexFilter(
        `[0:a]${STEREO},volume=${params.gainA}dB[a]`,
        `[1:a]${STEREO},volume=${params.gainB}dB[b]`,
        `[a][b]amix=inputs=2:duration=${params.length}:normalize=0,alimiter=limit=0.97[out]`,
      )
      .map('[out]')
      .output(outPath)
      .run();
    return { audio: outPath };
  },
});

export const AttachAudioNode = defineNode({
  id: 'audio.attach',
  meta: {
    title: 'Replace Audio',
    category: 'audio',
    icon: 'material-symbols:music-video-rounded',
    description: 'Замена аудио в видео: новый звук вместо старого или поверх него (replace / attach audio)',
  },
  inputs: {
    video: Port.video({ label: 'Video' }),
    audio: Port.audio({ label: 'Audio' }),
  },
  outputs: { video: Port.video({ label: 'Result' }) },
  params: {
    mode: Param.select({
      label: 'Mode',
      default: 'replace',
      options: [
        { value: 'replace', label: 'Replace' },
        { value: 'mix', label: 'Mix' },
      ],
    }),
    gain: Param.number({ label: 'Gain', default: 0, min: -40, max: 12, step: 0.5, unit: 'dB' }),
    loop: Param.boolean({ label: 'Loop audio', default: false }),
  },
  async processing({ inputs, params, ctx }) {
    const { path, info } = inputs.video;
    const outPath = ctx.tempFile('.mp4');
    const mix = params.mode === 'mix' && info.hasAudio;
    const command = ctx
      .ffmpeg()
      .input(path)
      .input(inputs.audio.path, ...(params.loop ? ['-stream_loop', '-1'] : []))
      .complexFilter(
        // apad keeps the picture going when the track is shorter than the video.
        `[1:a]${STEREO},volume=${params.gain}dB,apad[track]`,
        ...(mix
          ? [
              `[0:a]${STEREO},apad[own]`,
              '[own][track]amix=inputs=2:duration=longest:normalize=0,alimiter=limit=0.97[a]',
            ]
          : ['[track]anull[a]']),
      )
      .map('0:v', '[a]')
      // The picture is untouched, so copying it costs neither time nor quality.
      .output(outPath, { video: info.videoCodec === 'h264' ? 'copy' : 'h264' });
    if (info.duration) command.setDuration(info.duration);
    await command.run();
    return { video: outPath };
  },
});
