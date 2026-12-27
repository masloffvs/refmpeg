import { defineNode, NodeError, Param, Port, type MediaFile } from '@remppeg/node-sdk';
import { dryVoiceGraph } from './dry-voice.ts';
import { PLACES, positionGraph, type Place } from './position.ts';

export * from './dry-voice.ts';
export * from './position.ts';

export const DryVoiceNode = defineNode({
  id: 'audio.dry-voice',
  meta: {
    title: 'Dry Voice',
    category: 'audio',
    icon: 'material-symbols:record-voice-over-rounded',
    description: 'Делает стерильную (студийную или синтезированную) запись голоса естественнее: комната, микрофон, тихий фон',
  },
  inputs: { audio: Port.audio({ label: 'Voice' }) },
  outputs: { audio: Port.audio({ label: 'Result' }) },
  params: {
    room: Param.select({
      label: 'Room',
      default: 'room',
      options: [
        { value: 'booth', label: 'Будка' },
        { value: 'room', label: 'Комната' },
        { value: 'hall', label: 'Зал' },
      ],
    }),
    echo: Param.number({ label: 'Room echo', default: 30, min: 0, max: 100, integer: true, unit: '%' }),
    noise: Param.number({ label: 'Room noise', default: 30, min: 0, max: 100, integer: true, unit: '%' }),
    warmth: Param.number({ label: 'Mic warmth', default: 40, min: 0, max: 100, integer: true, unit: '%' }),
    alive: Param.number({ label: 'Movement', default: 30, min: 0, max: 100, integer: true, unit: '%' }),
  },
  async processing({ inputs, params, ctx }) {
    const duration = inputs.audio.info.duration;
    if (!duration) throw new NodeError('Не удалось узнать длительность записи');
    const outPath = ctx.tempFile('.flac');
    await ctx
      .ffmpeg()
      .input(inputs.audio.path)
      .complexFilter(...dryVoiceGraph(params, duration))
      .map('[a]')
      .setDuration(duration)
      .output(outPath)
      .run();
    return { audio: outPath };
  },
});

export const StereoPositionNode = defineNode({
  id: 'audio.stereo-position',
  meta: {
    title: 'Stereo Position',
    category: 'audio',
    icon: 'material-symbols:spatial-audio-rounded',
    description: 'Расставляет до трёх источников звука вокруг слушателя: слева, справа, ближе, дальше, в поле или в зале',
  },
  inputs: {
    a: Port.audio({ label: 'Source A' }),
    b: Port.audio({ label: 'Source B', optional: true }),
    c: Port.audio({ label: 'Source C', optional: true }),
  },
  outputs: { audio: Port.audio({ label: 'Stereo' }) },
  params: {
    scene: Param.scene({
      label: 'Scene',
      sources: ['a', 'b', 'c'],
      default: [{ x: -0.35, y: 0.3 }, { x: 0.35, y: 0.3 }, { x: 0, y: 0.6 }],
    }),
    place: Param.select({
      label: 'Place',
      default: 'room',
      options: (Object.keys(PLACES) as Place[]).map((value) => ({ value, label: PLACES[value].label })),
    }),
    echo: Param.number({ label: 'Echo', default: 100, min: 0, max: 200, integer: true, unit: '%' }),
  },
  async processing({ inputs, params, ctx }) {
    const placed = [inputs.a, inputs.b, inputs.c].flatMap((source, i) => (source ? [{ source: source as MediaFile, point: params.scene[i]! }] : []));
    const duration = Math.max(...placed.map(({ source }) => source.info.duration ?? 0));
    if (!(duration > 0)) throw new NodeError('Не удалось узнать длительность звука');
    const outPath = ctx.tempFile('.flac');
    const command = ctx.ffmpeg();
    for (const { source } of placed) command.input(source.path);
    await command
      .complexFilter(...positionGraph(placed.map(({ point }) => point), params.place, params.echo))
      .map('[a]')
      // The echo is not waited for, so that the result stays as long as what went in.
      .setDuration(duration)
      .output(outPath)
      .run();
    return { audio: outPath };
  },
});
