import { defineNode, Param, Port } from '@remppeg/node-sdk';

export const TrimNode = defineNode({
  id: 'video.trim',
  meta: {
    title: 'Trim Video',
    category: 'editing',
    icon: 'material-symbols:content-cut-rounded',
    description: 'Обрезка видео по начальному и конечному времени',
  },
  inputs: {
    video: Port.video({ label: 'Source' }),
  },
  outputs: {
    video: Port.video({ label: 'Trimmed' }),
  },
  params: {
    start: Param.number({ label: 'Start (sec)', default: 0, min: 0, step: 0.1 }),
    end: Param.number({ label: 'End (sec)', default: 5, min: 0.1, step: 0.1 }),
    accurate: Param.boolean({ label: 'Frame-accurate re-encode', default: true }),
  },
  validate: ({ start, end }) => (end > start ? null : 'End должен быть больше Start'),
  async processing({ inputs, params, ctx }) {
    const outPath = ctx.tempFile('.mp4');
    await ctx
      .ffmpeg()
      .input(inputs.video.path)
      .setStartTime(params.start)
      .setDuration(params.end - params.start)
      .output(outPath, { reencode: params.accurate })
      .run();
    return { video: outPath };
  },
});
