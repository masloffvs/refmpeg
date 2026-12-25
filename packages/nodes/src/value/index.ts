import { defineNode, NodeError, Param, Port } from '@remppeg/node-sdk';

export const NumberNode = defineNode({
  id: 'value.number',
  runtime: 'inline',
  meta: {
    title: 'Number',
    category: 'value',
    icon: 'material-symbols:numbers-rounded',
    description: 'Число, которым можно управлять сразу несколькими нодами',
  },
  inputs: {},
  outputs: { value: Port.number({ label: 'Value' }) },
  params: { value: Param.number({ label: 'Value', default: 1, step: 0.1 }) },
  processing: ({ params }) => ({ value: params.value }),
});

export const TextValueNode = defineNode({
  id: 'value.text',
  runtime: 'inline',
  meta: {
    title: 'Text Value',
    category: 'value',
    icon: 'material-symbols:text-fields-rounded',
    description: 'Строка для титров и подписей',
  },
  inputs: {},
  outputs: { value: Port.string({ label: 'Value' }) },
  params: { value: Param.text({ label: 'Value', default: '', multiline: true }) },
  processing: ({ params }) => ({ value: params.value }),
});

export const MathNode = defineNode({
  id: 'value.math',
  runtime: 'inline',
  meta: {
    title: 'Math',
    category: 'value',
    icon: 'material-symbols:calculate-outline-rounded',
    description: 'Арифметика над двумя числами',
  },
  inputs: {},
  outputs: { value: Port.number({ label: 'Result' }) },
  params: {
    a: Param.number({ label: 'A', default: 0, connectable: true }),
    operation: Param.select({
      label: 'Operation',
      default: 'add',
      options: [
        { value: 'add', label: 'A + B' },
        { value: 'subtract', label: 'A − B' },
        { value: 'multiply', label: 'A × B' },
        { value: 'divide', label: 'A ÷ B' },
      ],
    }),
    b: Param.number({ label: 'B', default: 0, connectable: true }),
  },
  processing({ params: { a, b, operation } }) {
    switch (operation) {
      case 'add':
        return { value: a + b };
      case 'subtract':
        return { value: a - b };
      case 'multiply':
        return { value: a * b };
      case 'divide':
        if (b === 0) throw new NodeError('Деление на ноль');
        return { value: a / b };
    }
  },
});

/** Needs only the probe, never the file, so it is evaluated without a worker. */
export const MediaInfoNode = defineNode({
  id: 'value.media-info',
  runtime: 'inline',
  meta: {
    title: 'Media Info',
    category: 'value',
    icon: 'material-symbols:info-outline-rounded',
    description: 'Длительность, размер и частота кадров как числа',
  },
  inputs: { media: Port.video({ label: 'Media', accepts: ['audio', 'image'] }) },
  outputs: {
    duration: Port.number({ label: 'Duration' }),
    width: Port.number({ label: 'Width' }),
    height: Port.number({ label: 'Height' }),
    fps: Port.number({ label: 'FPS' }),
  },
  params: {},
  processing: ({ inputs: { media } }) => ({
    duration: media.info.duration ?? 0,
    width: media.info.width ?? 0,
    height: media.info.height ?? 0,
    fps: media.info.fps ?? 0,
  }),
});
