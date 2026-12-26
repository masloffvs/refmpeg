import { defineNode, NodeError, Param, Port, type MediaFile, type ProcessingContext } from '@remppeg/node-sdk';
import { buildAss, buildSrt, type Transcript } from './ass.ts';

export const language = Param.select({
  label: 'Language',
  default: 'auto',
  options: [
    { value: 'auto', label: 'Auto' },
    { value: 'ru', label: 'Русский' },
    { value: 'en', label: 'English' },
    { value: 'uk', label: 'Українська' },
    { value: 'es', label: 'Español' },
    { value: 'de', label: 'Deutsch' },
    { value: 'fr', label: 'Français' },
  ],
});
const hint = Param.text({
  label: 'Names and terms', default: '', maxLength: 500,
  description: 'Слова, которые часто распознаются неверно: имена, бренды',
});

export async function listen(ctx: ProcessingContext, inputs: Record<string, MediaFile>, options: Record<string, unknown>) {
  const out = await ctx.ml({ task: 'transcribe', inputs, options });
  const transcript = JSON.parse(await ctx.readText(out.data!)) as Transcript;
  if (transcript.segments.length === 0) throw new NodeError('Речи не нашлось');
  return transcript;
}
const plain = (transcript: Transcript) => transcript.segments.map((segment) => segment.text).join('\n');

export const LocalTranscribeNode = defineNode({
  id: 'ai.transcribe-local',
  meta: {
    title: 'Transcribe (local)',
    category: 'ai',
    icon: 'material-symbols:speech-to-text-rounded',
    description: 'Расшифровывает речь на самом сервере (Whisper): бесплатно и без ключей',
  },
  inputs: { audio: Port.audio({ label: 'Audio or video', accepts: ['video'] }) },
  outputs: { text: Port.string({ label: 'Text' }), srt: Port.string({ label: 'SRT' }) },
  params: { language, hint },
  async processing({ inputs, params, ctx }) {
    const transcript = await listen(ctx, { audio: inputs.audio }, { ...params });
    return { text: plain(transcript), srt: buildSrt(transcript) };
  },
});

export const CaptionsNode = defineNode({
  id: 'reels.captions',
  meta: {
    title: 'Auto Captions',
    category: 'reels',
    icon: 'material-symbols:subtitles-rounded',
    description: 'Распознаёт речь и накладывает субтитры по словам, как в Reels (Whisper, локально)',
  },
  inputs: { video: Port.video({ label: 'Video' }) },
  outputs: {
    video: Port.video({ label: 'Result' }),
    text: Port.string({ label: 'Text' }),
    srt: Port.string({ label: 'SRT' }),
  },
  params: {
    language,
    look: Param.select({
      label: 'Style',
      default: 'box',
      options: [
        { value: 'box', label: 'Highlight' },
        { value: 'color', label: 'Color word' },
        { value: 'pop', label: 'Pop' },
        { value: 'word', label: 'One word' },
      ],
    }),
    words: Param.number({ label: 'Words at once', default: 3, min: 1, max: 6, integer: true }),
    position: Param.select({
      label: 'Position',
      default: 'bottom',
      options: [
        { value: 'bottom', label: 'Bottom' },
        { value: 'center', label: 'Center' },
        { value: 'top', label: 'Top' },
      ],
    }),
    size: Param.number({ label: 'Size', default: 8, min: 3, max: 16, step: 0.5, unit: '%' }),
    color: Param.color({ label: 'Text color', default: '#FFFFFF' }),
    accent: Param.color({ label: 'Highlight color', default: '#E1306C' }),
    font: Param.select({
      label: 'Font',
      default: 'Inter',
      options: ['Inter', 'Roboto', 'DejaVu Sans'].map((value) => ({ value, label: value })),
    }),
    uppercase: Param.boolean({ label: 'Uppercase', default: true }),
    hint,
  },
  async processing({ inputs, params, ctx }) {
    const { path, info } = inputs.video;
    const { language, hint, look, words, position, size, color, accent, font, uppercase } = params;
    const transcript = await listen(ctx, { video: inputs.video }, { language, hint });
    const ass = await ctx.writeText(
      '.ass',
      buildAss(transcript, {
        width: info.width ?? 1080, height: info.height ?? 1920,
        look, words, position, size, color, accent, font, uppercase,
      }),
    );
    const outPath = ctx.tempFile('.mp4');
    await ctx
      .ffmpeg()
      .input(path)
      .videoFilter(`ass=${ass}`)
      .output(outPath, { audio: info.audioCodec === 'aac' ? 'copy' : 'aac' })
      .run();
    return { video: outPath, text: plain(transcript), srt: buildSrt(transcript) };
  },
});
