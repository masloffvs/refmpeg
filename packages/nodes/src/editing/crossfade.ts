import { defineNode, NodeError, Param, Port } from '@remppeg/node-sdk';
import { audioChain, fitFilter } from '../filters.ts';

export const CrossfadeNode = defineNode({
  id: 'video.crossfade',
  meta: {
    title: 'Transition',
    category: 'editing',
    icon: 'material-symbols:transition-fade-rounded',
    description: 'Переход между двумя клипами с перекрытием видео и звука',
  },
  inputs: {
    a: Port.video({ label: 'From' }),
    b: Port.video({ label: 'To' }),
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
  },
  async processing({ inputs, params, ctx }) {
    const lengthA = inputs.a.info.duration ?? 0;
    const lengthB = inputs.b.info.duration ?? 0;
    if (Math.min(lengthA, lengthB) <= params.duration) {
      throw new NodeError('Переход длиннее одного из клипов');
    }
    const { width, height, fps } = inputs.a.info;
    const prepare = `${fitFilter(width ?? 1920, height ?? 1080, 'contain')},fps=${fps ?? 30},settb=AVTB,format=yuv420p`;
    const outPath = ctx.tempFile('.mp4');
    await ctx
      .ffmpeg()
      .input(inputs.a.path)
      .input(inputs.b.path)
      .complexFilter(
        `[0:v]${prepare}[va]`,
        `[1:v]${prepare}[vb]`,
        `[va][vb]xfade=transition=${params.transition}:duration=${params.duration}:offset=${(lengthA - params.duration).toFixed(3)}[v]`,
        audioChain(inputs.a, 0, 'aa'),
        audioChain(inputs.b, 1, 'ab'),
        `[aa][ab]acrossfade=d=${params.duration}[a]`,
      )
      .map('[v]', '[a]')
      .expectDuration(lengthA + lengthB - params.duration)
      .output(outPath)
      .run();
    return { video: outPath };
  },
});
