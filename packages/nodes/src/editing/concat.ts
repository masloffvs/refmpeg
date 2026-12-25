import { defineNode, inSequence, Param, Port } from '@remppeg/node-sdk';
import { audioChain, fitFilter } from '../filters.ts';

export const ConcatNode = defineNode({
  id: 'video.concat',
  version: 2,
  meta: {
    title: 'Video Sequence',
    category: 'editing',
    icon: 'material-symbols:playlist-add-rounded',
    description: 'Склеивает видео последовательно, одно за другим, в один файл. Размер и частота кадров — от первого',
  },
  inputs: Port.sequence('video', { label: 'Clip' }),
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
    const clips = inSequence(inputs);
    const { width, height, fps } = clips[0]!.info;
    const size = fitFilter(width ?? 1920, height ?? 1080, params.fit);
    const total = clips.reduce((sum, clip) => sum + (clip.info.duration ?? 0), 0);

    // One clip at a time: a single command would keep every decoder open and, with a dozen
    // Full HD clips, run out of the worker's memory.
    const parts: string[] = [];
    let done = 0;
    for (const clip of clips) {
      const part = ctx.tempFile('.mov');
      const duration = clip.info.duration ?? 0;
      const command = ctx
        .ffmpeg()
        .input(clip.path)
        .complexFilter(
          `[0:v]${size},fps=${fps ?? 30},format=yuv420p[v]`,
          // Sound as long as the picture, or every clip would shift the ones after it.
          `${audioChain(clip, 0, 'sound')};[sound]${duration > 0 ? 'apad' : 'anull'}[a]`,
        )
        .map('[v]', '[a]')
        .output(part, { video: 'h264', audio: 'pcm' });
      if (duration > 0) command.setDuration(duration);
      const share = (seconds: number) => (total > 0 ? (seconds / total) * 95 : 0);
      await command.run({ progress: [share(done), share(done + duration)] });
      done += duration;
      parts.push(part);
    }

    const list = await ctx.writeText('.txt', parts.map((path) => `file '${path}'\n`).join(''));
    const outPath = ctx.tempFile('.mp4');
    await ctx
      .ffmpeg()
      .input(list, '-f', 'concat', '-safe', '0')
      .expectDuration(total)
      .output(outPath, { video: 'copy', audio: 'aac' })
      .run({ progress: [95, 100] });
    return { video: outPath };
  },
});
