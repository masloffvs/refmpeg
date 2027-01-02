import { defineNode, NodeError, Param, Port } from '@remppeg/node-sdk';

/** The part of a track from `start` to `end`; `length` is what is left, for the fade out. */
export function trimFilters(start: number, end: number, length: number, fadeIn: number, fadeOut: number): string[] {
  const filters = [`atrim=start=${start}${end > 0 ? `:end=${end}` : ''}`, 'asetpts=PTS-STARTPTS'];
  if (fadeIn > 0) filters.push(`afade=t=in:st=0:d=${fadeIn}`);
  if (fadeOut > 0) filters.push(`afade=t=out:st=${Math.max(0, length - fadeOut).toFixed(3)}:d=${fadeOut}`);
  return filters;
}

export const AudioTrimNode = defineNode({
  id: 'audio.trim',
  meta: {
    title: 'Trim Audio',
    category: 'audio',
    icon: 'material-symbols:content-cut-rounded',
    description: 'Вырезает кусок дорожки по времени начала и конца, с плавными краями (trim / cut audio)',
  },
  inputs: { audio: Port.audio({ label: 'Source' }) },
  outputs: { audio: Port.audio({ label: 'Trimmed' }) },
  params: {
    start: Param.timecode({ label: 'Start', default: 0, connectable: true }),
    end: Param.timecode({ label: 'End', default: 0, connectable: true, description: '0 — до конца дорожки' }),
    fadeIn: Param.number({ label: 'Fade in', default: 0, min: 0, max: 10, step: 0.1, unit: 's' }),
    fadeOut: Param.number({ label: 'Fade out', default: 0, min: 0, max: 10, step: 0.1, unit: 's' }),
  },
  // Also run with the values that came by wires, just before processing.
  validate: ({ start, end }) => (end === 0 || end > start ? null : 'End должен быть больше Start'),
  async processing({ inputs, params, ctx }) {
    const total = inputs.audio.info.duration ?? 0;
    if (total && params.start >= total) throw new NodeError(`Дорожка длится ${total.toFixed(1)} с: начинать обрезку негде`);
    const until = params.end > 0 ? Math.min(params.end, total || params.end) : total;
    const length = Math.max(0, until - params.start);
    const outPath = ctx.tempFile('.flac');
    await ctx
      .ffmpeg()
      .input(inputs.audio.path)
      .audioFilter(...trimFilters(params.start, params.end, length, params.fadeIn, params.fadeOut))
      .expectDuration(length || null)
      .output(outPath)
      .run();
    return { audio: outPath };
  },
});
