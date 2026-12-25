import { defineNode, NodeError, Param, Port } from '@remppeg/node-sdk';
import { EVEN } from '../filters.ts';

export const FadeNode = defineNode({
  id: 'video.fade',
  meta: {
    title: 'Fade In / Out',
    category: 'editing',
    icon: 'material-symbols:gradient-rounded',
    description: 'Плавное появление и затухание картинки вместе со звуком',
  },
  inputs: { video: Port.video({ label: 'Source' }) },
  outputs: { video: Port.video({ label: 'Result' }) },
  params: {
    fadeIn: Param.number({ label: 'Fade in', default: 0.5, min: 0, max: 5, unit: 's' }),
    fadeOut: Param.number({ label: 'Fade out', default: 0.5, min: 0, max: 5, unit: 's' }),
  },
  async processing({ inputs, params, ctx }) {
    const duration = inputs.video.info.duration ?? 0;
    if (params.fadeIn + params.fadeOut > duration) {
      throw new NodeError('Сумма фейдов длиннее самого клипа');
    }
    const outAt = (duration - params.fadeOut).toFixed(3);
    const video: string[] = [];
    const audio: string[] = [];
    if (params.fadeIn > 0) {
      video.push(`fade=t=in:st=0:d=${params.fadeIn}`);
      audio.push(`afade=t=in:st=0:d=${params.fadeIn}`);
    }
    if (params.fadeOut > 0) {
      video.push(`fade=t=out:st=${outAt}:d=${params.fadeOut}`);
      audio.push(`afade=t=out:st=${outAt}:d=${params.fadeOut}`);
    }
    const outPath = ctx.tempFile('.mp4');
    const command = ctx.ffmpeg().input(inputs.video.path).videoFilter(...video, EVEN);
    if (inputs.video.info.hasAudio) command.audioFilter(...audio);
    await command.output(outPath).run();
    return { video: outPath };
  },
});
