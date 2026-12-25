import { defineNode, Param, Port } from '@remppeg/node-sdk';
import { EVEN, tempoFilter } from '../filters.ts';

export const SpeedNode = defineNode({
  id: 'video.speed',
  meta: {
    title: 'Speed',
    category: 'editing',
    icon: 'material-symbols:speed-rounded',
    description: 'Ускорение или замедление с сохранением высоты звука',
  },
  inputs: { video: Port.video({ label: 'Source' }) },
  outputs: { video: Port.video({ label: 'Result' }) },
  params: {
    factor: Param.number({
      label: 'Speed',
      default: 1.5,
      min: 0.25,
      max: 4,
      step: 0.05,
      unit: '×',
      connectable: true,
    }),
    audio: Param.boolean({ label: 'Keep audio', default: true }),
  },
  async processing({ inputs, params, ctx }) {
    const { info, path } = inputs.video;
    const outPath = ctx.tempFile('.mp4');
    const withAudio = params.audio && info.hasAudio;
    const command = ctx
      .ffmpeg()
      .input(path)
      .videoFilter(`setpts=PTS/${params.factor}`, `fps=${info.fps ?? 30}`, EVEN)
      .expectDuration((info.duration ?? 0) / params.factor)
      .output(outPath, withAudio ? {} : { audio: 'none' });
    if (withAudio) command.audioFilter(tempoFilter(params.factor));
    await command.run();
    return { video: outPath };
  },
});
