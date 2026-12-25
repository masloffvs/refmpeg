import { defineNode, Param, Port } from '@remppeg/node-sdk';

export const VideoSourceNode = defineNode({
  id: 'source.video',
  runtime: 'inline',
  meta: {
    title: 'Video',
    category: 'source',
    icon: 'material-symbols:movie-rounded',
    description: 'Видеофайл из медиатеки проекта',
  },
  inputs: {},
  outputs: { video: Port.video({ label: 'Video' }) },
  params: { asset: Param.asset({ label: 'File', accept: 'video' }) },
  processing: ({ params }) => ({ video: params.asset.path }),
});

export const AudioSourceNode = defineNode({
  id: 'source.audio',
  runtime: 'inline',
  meta: {
    title: 'Audio',
    category: 'source',
    icon: 'material-symbols:music-note-rounded',
    description: 'Аудиофайл из медиатеки проекта',
  },
  inputs: {},
  outputs: { audio: Port.audio({ label: 'Audio' }) },
  params: { asset: Param.asset({ label: 'File', accept: 'audio' }) },
  processing: ({ params }) => ({ audio: params.asset.path }),
});

export const ImageSourceNode = defineNode({
  id: 'source.image',
  runtime: 'inline',
  meta: {
    title: 'Image',
    category: 'source',
    icon: 'material-symbols:image-rounded',
    description: 'Изображение из медиатеки проекта',
  },
  inputs: {},
  outputs: { image: Port.image({ label: 'Image' }) },
  params: { asset: Param.asset({ label: 'File', accept: 'image' }) },
  processing: ({ params }) => ({ image: params.asset.path }),
});
