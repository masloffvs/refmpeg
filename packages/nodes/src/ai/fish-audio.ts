import { defineNode, NodeError, Param, Port, type MediaFile } from '@remppeg/node-sdk';

const SPEECH = [
  { value: 's3-pro-free', label: 'Бесплатная' },
  { value: 's3-pro', label: 'S3 Pro' },
  { value: 'drama-3', label: 'Drama 3' },
] as const;
const LANGUAGES = ['ru', 'en', 'uk', 'es', 'de', 'fr', 'it', 'pt', 'pl', 'tr', 'ar', 'hi', 'zh', 'ja', 'ko'] as const;
/** Ten to thirty seconds are enough to clone a voice; the rest would only make the request heavier. */
const SAMPLE_SECONDS = 60;

export const FishSpeechNode = defineNode({
  id: 'ai.fish-speech',
  runtime: 'remote',
  meta: {
    title: 'Fish Audio TTS',
    category: 'ai',
    icon: 'material-symbols:record-voice-over-outline-rounded',
    description: 'Озвучивает текст: голосом из библиотеки Fish Audio или клоном того, что звучит на входе. Эмоции пишутся в скобках: [laughing]',
  },
  inputs: { sample: Port.audio({ label: 'Voice sample', optional: true }) },
  outputs: { audio: Port.audio({ label: 'Speech' }) },
  params: {
    account: Param.account({ provider: 'fishaudio' }),
    text: Param.text({
      label: 'Text', default: '', multiline: true, maxLength: 30_000, connectable: true, placeholder: 'Что произнести',
    }),
    model: Param.select({ label: 'Model', default: 's3-pro-free', options: SPEECH }),
    voice: Param.text({
      label: 'Voice ID', default: '', maxLength: 100, placeholder: 'С fish.audio; пусто — голос по умолчанию',
    }),
    sampleText: Param.text({
      label: 'Sample transcript', default: '', multiline: true, maxLength: 5000, connectable: true,
      placeholder: 'Что сказано в образце голоса',
    }),
    speed: Param.number({ label: 'Speed', default: 1, min: 0.5, max: 2, step: 0.05, slider: true }),
    volume: Param.number({ label: 'Volume, dB', default: 0, min: -20, max: 20, step: 1 }),
  },
  validate({ text, model, speed, volume }) {
    if (text.trim() === '') return 'Заполните «Text»';
    if (model === 's3-pro-free' && (speed !== 1 || volume !== 0)) return 'Бесплатная модель не меняет скорость и громкость';
    return null;
  },
  async processing({ inputs, params, ctx }) {
    const { text, model, speed, volume } = params;
    const voice = params.voice.trim();
    const sample = inputs.sample as MediaFile | undefined;
    let reference: { audio: MediaFile; text: string } | null = null;
    if (sample) {
      const said = params.sampleText.trim();
      if (voice) throw new NodeError('Выберите одно: «Voice ID» или образец голоса на входе');
      if (!said) throw new NodeError('Для клонирования нужен текст образца: впишите его или соедините с Fish Audio Transcribe');
      const path = ctx.tempFile('.flac');
      await ctx.ffmpeg().input(sample.path).setDuration(SAMPLE_SECONDS).output(path).outputOptions('-ac', '1').run();
      reference = { audio: { ...sample, path }, text: said };
    }
    const { audio } = (await ctx.callModel({
      provider: 'fishaudio',
      accountId: params.account,
      model,
      input: {
        text,
        format: 'mp3',
        mp3_bitrate: 192,
        ...(voice ? { reference_id: voice } : {}),
        ...(reference ? { references: [reference] } : {}),
        ...(speed === 1 && volume === 0 ? {} : { prosody: { speed, volume } }),
      },
    })) as { audio: string };
    return { audio: await ctx.download(audio, 'audio') };
  },
});

export const FishTranscribeNode = defineNode({
  id: 'ai.fish-transcribe',
  runtime: 'remote',
  meta: {
    title: 'Fish Audio Transcribe',
    category: 'ai',
    icon: 'material-symbols:speech-to-text-rounded',
    description: 'Речь → текст через Fish Audio, записи до часа',
  },
  inputs: { audio: Port.audio({ label: 'Audio' }) },
  outputs: { text: Port.string({ label: 'Transcript' }) },
  params: {
    account: Param.account({ provider: 'fishaudio' }),
    language: Param.select({
      label: 'Language',
      default: 'auto',
      options: [{ value: 'auto', label: 'Авто' }, ...LANGUAGES.map((value) => ({ value, label: value }))],
    }),
    verbatim: Param.boolean({
      label: 'Verbatim', default: false, description: 'Оставлять «э-э», повторы и оговорки',
    }),
  },
  async processing({ inputs, params, ctx }) {
    const { language, verbatim } = params;
    // Mono AAC: an hour of it stays well under the upload limit, whatever came in.
    const path = ctx.tempFile('.m4a');
    await ctx.ffmpeg().input(inputs.audio.path).output(path, { audioBitrate: '96k' }).outputOptions('-ac', '1').run();
    const { text } = (await ctx.callModel({
      provider: 'fishaudio',
      accountId: params.account,
      model: 'transcribe-2-pro',
      input: {
        audio: { ...inputs.audio, path },
        ...(language === 'auto' ? {} : { language }),
        verbatim,
      },
    })) as { text: string };
    if (!text) throw new NodeError('Fish Audio не услышал речи в этой записи');
    return { text };
  },
});
