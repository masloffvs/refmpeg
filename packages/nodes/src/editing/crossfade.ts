import { defineNode, NodeError, Param, Port } from '@remppeg/node-sdk';
import { audioChain, fitFilter } from '../filters.ts';
import { soundChains, soundParams, transitionSound } from './transition-sound.ts';

export { hitChain } from './transition-sound.ts';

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
    ...soundParams,
  },
  async processing({ inputs, params, ctx }) {
    const lengthA = inputs.a.info.duration ?? 0;
    const lengthB = inputs.b.info.duration ?? 0;
    if (Math.min(lengthA, lengthB) <= params.duration) {
      throw new NodeError('Переход длиннее одного из клипов');
    }
    const { width, height, fps } = inputs.a.info;
    const prepare = `${fitFilter(width ?? 1920, height ?? 1080, 'contain')},fps=${fps ?? 30},settb=AVTB,format=yuv420p`;
    const effect = await transitionSound(ctx, inputs.sound, params);

    const outPath = ctx.tempFile('.mp4');
    const command = ctx.ffmpeg().input(inputs.a.path).input(inputs.b.path);
    if (effect) {
      const middle = lengthA - params.duration / 2 + params.sfxOffset / 1000;
      command.input(effect.path).complexFilter(...soundChains(effect, 2, middle, 'cross'));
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
