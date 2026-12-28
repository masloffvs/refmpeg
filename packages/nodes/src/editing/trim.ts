import { defineNode, NodeError, Param, Port } from '@remppeg/node-sdk';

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
    start: Param.number({ label: 'Start (sec)', default: 0, min: 0, step: 0.1, connectable: true }),
    end: Param.number({ label: 'End (sec)', default: 5, min: 0, step: 0.1, connectable: true, description: '0 — до конца ролика' }),
    accurate: Param.boolean({ label: 'Frame-accurate re-encode', default: true }),
  },
  // Also run with the values that came by wires, just before processing.
  validate: ({ start, end }) => (end === 0 || end > start ? null : 'End должен быть больше Start'),
  async processing({ inputs, params, ctx }) {
    const total = inputs.video.info.duration;
    if (total && params.start >= total) throw new NodeError(`Ролик длится ${total.toFixed(1)} с: начинать обрезку негде`);
    const outPath = ctx.tempFile('.mp4');
    const command = ctx.ffmpeg().input(inputs.video.path).setStartTime(params.start);
    if (params.end > 0) command.setDuration(params.end - params.start);
    else if (total) command.expectDuration(total - params.start);
    await command.output(outPath, { reencode: params.accurate }).run();
    return { video: outPath };
  },
});
