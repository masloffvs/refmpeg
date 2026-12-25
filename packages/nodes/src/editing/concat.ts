import { defineNode, Param, Port } from '@remppeg/node-sdk';
import { audioChain, fitFilter } from '../filters.ts';

export const ConcatNode = defineNode({
  id: 'video.concat',
  meta: {
    title: 'Concat',
    category: 'editing',
    icon: 'material-symbols:playlist-add-rounded',
    description: 'Склейка до четырёх клипов подряд. Размер и частота кадров берутся из первого',
  },
  inputs: {
    a: Port.video({ label: 'Clip A' }),
    b: Port.video({ label: 'Clip B' }),
    c: Port.video({ label: 'Clip C', optional: true }),
    d: Port.video({ label: 'Clip D', optional: true }),
  },
  outputs: { video: Port.video({ label: 'Joined' }) },
  params: {
    fit: Param.select({
      label: 'Fit',
      default: 'contain',
      options: [
        { value: 'contain', label: 'Contain' },
        { value: 'cover', label: 'Cover' },
      ],
    }),
  },
  async processing({ inputs, params, ctx }) {
    const clips = [inputs.a, inputs.b, inputs.c, inputs.d].filter((clip) => clip !== undefined);
    const { width, height, fps } = inputs.a.info;
    const size = fitFilter(width ?? 1920, height ?? 1080, params.fit);
    const outPath = ctx.tempFile('.mp4');
    const command = ctx.ffmpeg();

    clips.forEach((clip, i) => {
      command
        .input(clip.path)
        .complexFilter(
          `[${i}:v]${size},fps=${fps ?? 30},format=yuv420p[v${i}]`,
          audioChain(clip, i, `a${i}`),
        );
    });
    await command
      .complexFilter(
        `${clips.map((_, i) => `[v${i}][a${i}]`).join('')}concat=n=${clips.length}:v=1:a=1[v][a]`,
      )
      .map('[v]', '[a]')
      .expectDuration(clips.reduce((sum, clip) => sum + (clip.info.duration ?? 0), 0))
      .output(outPath)
      .run();
    return { video: outPath };
  },
});
