import { defineNode, ffColor, Param, Port } from '@remppeg/node-sdk';

const side = (label: string, value: number) =>
  Param.number({ label, default: value, min: 2, max: 7680, integer: true, unit: 'px', slider: false, connectable: true });

export const ColorSourceNode = defineNode({
  id: 'source.color',
  meta: {
    title: 'Color',
    category: 'source',
    icon: 'material-symbols:format-color-fill-rounded',
    description: 'Картинка одного цвета нужного размера: фон, подложка, заливка',
  },
  inputs: {},
  outputs: { image: Port.image({ label: 'Image' }), hex: Port.string({ label: 'Hex' }) },
  params: {
    color: Param.color({ label: 'Color', default: '#1E1E2E' }),
    width: side('Width', 1080),
    height: side('Height', 1920),
  },
  async processing({ params: { color, width, height }, ctx }) {
    const outPath = ctx.tempFile('.png');
    await ctx
      .ffmpeg()
      .generate(`color=c=${ffColor(color)}:s=${width}x${height}`)
      .outputOptions('-frames:v', '1')
      .output(outPath)
      .run();
    return { image: outPath, hex: color.toUpperCase() };
  },
});
