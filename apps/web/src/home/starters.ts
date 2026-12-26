import { inputHandle, outputHandle, type Graph } from '@remppeg/node-sdk';
import { registry } from '@remppeg/nodes';

export const starters = [
  { id: 'trim', name: 'Обрезка видео', detail: 'Фрагмент в MP4', tone: 'bg-primary-container text-on-primary-container' },
  { id: 'portrait', name: 'Видео 9:16', detail: '1080 × 1920 пикселей', tone: 'bg-tertiary-container text-on-tertiary-container' },
  { id: 'sound', name: 'Звук из видео', detail: 'Дорожка в FLAC', tone: 'bg-secondary-container text-on-secondary-container' },
] as const;
export type Starter = (typeof starters)[number];

export function starterGraph(id: Starter['id']): Graph {
  const sound = id === 'sound';
  const middle = sound ? 'adapter.extract-audio' : id === 'trim' ? 'video.trim' : 'video.resize';
  const chain = ['source.video', middle, sound ? 'audio.volume' : 'output.export'];
  return {
    version: 1,
    nodes: chain.map((type, i) => ({
      id: type, type, position: { x: 360 * i, y: 0 },
      params: {
        ...registry.get(type)!.defaults,
        ...(type === 'video.resize' ? { width: 1080, height: 1920, fit: 'cover' } : {}),
      },
    })),
    edges: chain.slice(1).map((target, i) => {
      const port = sound && i === 1 ? 'audio' : 'video';
      const source = chain[i]!;
      const sourceHandle = outputHandle(port);
      const targetHandle = inputHandle(port);
      return { id: `${source}:${sourceHandle}→${target}:${targetHandle}`, source, sourceHandle, target, targetHandle };
    }),
  };
}
