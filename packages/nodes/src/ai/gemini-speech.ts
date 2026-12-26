import { defineNode, NodeError, Param, Port } from '@remppeg/node-sdk';

/** The thirty prebuilt voices; all of them speak every supported language, Russian included. */
const VOICES = [
  'Kore', 'Puck', 'Charon', 'Zephyr', 'Fenrir', 'Leda', 'Orus', 'Aoede', 'Callirrhoe', 'Autonoe', 'Enceladus',
  'Iapetus', 'Umbriel', 'Algieba', 'Despina', 'Erinome', 'Algenib', 'Rasalgethi', 'Laomedeia', 'Achernar',
  'Alnilam', 'Schedar', 'Gacrux', 'Pulcherrima', 'Achird', 'Zubenelgenubi', 'Vindemiatrix', 'Sadachbia',
  'Sadaltager', 'Sulafat',
];

export const GeminiSpeechNode = defineNode({
  id: 'ai.gemini-speech',
  runtime: 'remote',
  meta: {
    title: 'Gemini TTS',
    category: 'ai',
    icon: 'material-symbols:text-to-speech-rounded',
    description: 'Озвучивает текст голосом Google Gemini, по-русски тоже',
  },
  inputs: {},
  outputs: { audio: Port.audio({ label: 'Speech' }) },
  params: {
    account: Param.account({ provider: 'gemini' }),
    text: Param.text({
      label: 'Text', default: '', multiline: true, maxLength: 20_000, connectable: true, placeholder: 'Что сказать',
    }),
    voice: Param.select({ label: 'Voice', default: 'Kore', options: VOICES.map((value) => ({ value, label: value })) }),
    style: Param.text({ label: 'Style', default: '', maxLength: 500, placeholder: 'Например: бодро, как блогер' }),
    model: Param.select({
      label: 'Model',
      default: 'gemini-3.8-flash-tts',
      options: [
        { value: 'gemini-3.8-flash-tts', label: 'Flash TTS' },
        { value: 'gemini-3.8-flash-lite-tts', label: 'Flash-Lite TTS' },
      ],
    }),
  },
  validate({ text }) {
    return text.trim() === '' ? 'Заполните «Text»' : null;
  },
  async processing({ params, ctx }) {
    const { account, text, voice, style, model } = params;
    const annotations = style.trim() ? { annotations: [{ type: 'speech_metadata', style: style.trim() }] } : {};
    const answer = (await ctx.callModel({
      provider: 'gemini',
      accountId: account,
      model,
      input: {
        input: [{ type: 'user_input', content: [{ type: 'text', text, ...annotations }] }],
        response_format: { type: 'audio' },
        generation_config: { speech_config: [{ voice }] },
      },
    })) as { audio?: string[] };
    const speech = answer.audio?.[0];
    if (!speech) throw new NodeError('Gemini не вернул звук');
    return { audio: await ctx.download(speech, 'audio') };
  },
});
