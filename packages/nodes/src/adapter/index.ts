import { defineNode, ffColor, NodeError, Param, Port } from '@remppeg/node-sdk';
import { EVEN, even } from '../filters.ts';

export const ExtractAudioNode = defineNode({
  id: 'adapter.extract-audio',
  meta: {
    title: 'Extract Audio',
    category: 'adapter',
    icon: 'material-symbols:audio-file-outline-rounded',
    description: 'video → audio: достаёт звуковую дорожку без потерь',
  },
  inputs: { video: Port.video({ label: 'Video' }) },
  outputs: { audio: Port.audio({ label: 'Audio' }) },
  params: {},
  async processing({ inputs, ctx }) {
    if (!inputs.video.info.hasAudio) throw new NodeError('В этом видео нет звуковой дорожки');
    const outPath = ctx.tempFile('.flac');
    await ctx.ffmpeg().input(inputs.video.path).output(outPath).run();
    return { audio: outPath };
  },
});

export const ExtractFrameNode = defineNode({
  id: 'adapter.extract-frame',
  meta: {
    title: 'Extract Frame',
    category: 'adapter',
    icon: 'material-symbols:filter-frames-outline-rounded',
    description: 'video → image: сохраняет один кадр в PNG',
  },
  inputs: { video: Port.video({ label: 'Video' }) },
  outputs: { image: Port.image({ label: 'Frame' }) },
  params: { time: Param.timecode({ label: 'Time', default: 0, connectable: true }) },
  async processing({ inputs, params, ctx }) {
    const { duration, fps } = inputs.video.info;
    // Seeking to the very end yields no frame at all, so stop a little before it.
    const last = Math.max(0, (duration ?? 0) - 1.5 / (fps ?? 25));
    const outPath = ctx.tempFile('.png');
    await ctx
      .ffmpeg()
      .input(inputs.video.path)
      .setStartTime(Math.min(params.time, last))
      .outputOptions('-frames:v', '1', '-update', '1')
      .output(outPath)
      .run();
    return { image: outPath };
  },
});

export const ImageToVideoNode = defineNode({
  id: 'adapter.image-to-video',
  meta: {
    title: 'Image to Video',
    category: 'adapter',
    icon: 'material-symbols:slideshow-outline-rounded',
    description: 'image → video: статичный кадр или медленный наезд',
  },
  inputs: { image: Port.image({ label: 'Image' }) },
  outputs: { video: Port.video({ label: 'Video' }) },
  params: {
    duration: Param.number({
      label: 'Duration', default: 4, min: 0.1, max: 60, unit: 's', connectable: true,
    }),
    zoom: Param.number({ label: 'Zoom in', default: 0, min: 0, max: 50, step: 1, unit: '%' }),
  },
  async processing({ inputs, params, ctx }) {
    const fps = 30;
    const { width, height } = inputs.image.info;
    const fit = Math.min(1, 1920 / Math.max(width ?? 1920, height ?? 1080));
    const [w, h] = [even((width ?? 1920) * fit), even((height ?? 1080) * fit)];
    const frames = Math.max(1, Math.round(params.duration * fps));
    const outPath = ctx.tempFile('.mp4');
    const command = ctx.ffmpeg();
    if (params.zoom > 0) {
      const step = (params.zoom / 100 / frames).toFixed(8);
      // zoompan works on whole pixels; the 4× canvas hides the resulting jitter.
      command
        .input(inputs.image.path)
        .videoFilter(
          `scale=${w * 4}:${h * 4}`,
          `zoompan=z='1+${step}*on':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${frames}:s=${w}x${h}:fps=${fps}`,
        );
    } else {
      command
        .input(inputs.image.path, '-loop', '1', '-framerate', String(fps))
        .videoFilter(`scale=${w}:${h}`, 'setsar=1');
    }
    await command.setDuration(params.duration).output(outPath, { audio: 'none' }).run();
    return { video: outPath };
  },
});

export const WaveformNode = defineNode({
  id: 'adapter.waveform',
  meta: {
    title: 'Audio Waveform',
    category: 'adapter',
    icon: 'material-symbols:airwave-rounded',
    description: 'audio → video: рисует волну и оставляет звук',
  },
  inputs: { audio: Port.audio({ label: 'Audio' }) },
  outputs: { video: Port.video({ label: 'Video' }) },
  params: {
    color: Param.color({ label: 'Wave', default: '#AAC7FF' }),
    background: Param.color({ label: 'Background', default: '#111318' }),
    style: Param.select({
      label: 'Style',
      default: 'cline',
      options: [
        { value: 'cline', label: 'Bars' },
        { value: 'p2p', label: 'Line' },
      ],
    }),
  },
  async processing({ inputs, params, ctx }) {
    const outPath = ctx.tempFile('.mp4');
    await ctx
      .ffmpeg()
      .input(inputs.audio.path)
      .complexFilter(
        `[0:a]asplit[wave][a]`,
        `[wave]showwaves=s=1280x720:r=30:mode=${params.style}:colors=${ffColor(params.color)},format=yuva420p[w]`,
        `color=${ffColor(params.background)}:s=1280x720:r=30[bg]`,
        `[bg][w]overlay=shortest=1,${EVEN}[v]`,
      )
      .map('[v]', '[a]')
      .output(outPath)
      .run();
    return { video: outPath };
  },
});

export const NumberToTextNode = defineNode({
  id: 'adapter.number-to-text',
  runtime: 'inline',
  meta: {
    title: 'Number to Text',
    category: 'adapter',
    icon: 'material-symbols:format-quote-rounded',
    description: 'number → string: подставляет число в шаблон',
  },
  inputs: { number: Port.number({ label: 'Number' }) },
  outputs: { text: Port.string({ label: 'Text' }) },
  params: {
    template: Param.text({ label: 'Template', default: '{value}', placeholder: 'Take {value}' }),
    decimals: Param.number({ label: 'Decimals', default: 0, min: 0, max: 6, integer: true }),
  },
  processing: ({ inputs, params }) => ({
    text: params.template.replaceAll('{value}', inputs.number.toFixed(params.decimals)),
  }),
});
