/** A recipe unfolded into ordinary nodes, so that every shot can be changed by hand. */
import { inputHandle, outputHandle, SEQUENCE, type Graph } from '@remppeg/node-sdk';
import type { Recipe } from './format.ts';

export function formatGraph(recipe: Recipe): Graph {
  const nodes: Graph['nodes'] = [];
  const edges: Graph['edges'] = [];
  const add = (id: string, type: string, x: number, y: number, params: Record<string, unknown> = {}) => {
    nodes.push({ id, type, params, position: { x, y } });
    return id;
  };
  const link = (source: string, target: string, port: string, out = 'video') => {
    const sourceHandle = outputHandle(out);
    const targetHandle = inputHandle(port);
    edges.push({ id: `${source}:${sourceHandle}→${target}:${targetHandle}`, source, sourceHandle, target, targetHandle });
  };

  const parts = recipe.shots.map((shot, i) => {
    add(`clip-${i + 1}`, 'source.video', 0, i * 260);
    add(`shot-${i + 1}`, 'video.trim', 360, i * 260, { start: 0, end: Math.max(0.1, shot.length) });
    link(`clip-${i + 1}`, `shot-${i + 1}`, 'video');
    return `shot-${i + 1}`;
  });

  // A join takes up to 26; more are joined in turns, each taking what the one before made.
  let last = parts[0]!;
  let x = 720;
  for (let next = 1, n = 1; next < parts.length; n++, x += 360) {
    const id = add(`join-${n}`, 'video.concat', x, 0, { fit: 'cover' });
    const batch = [last, ...parts.slice(next, next + SEQUENCE.length - 1)];
    batch.forEach((source, i) => link(source, id, SEQUENCE[i]!));
    next += SEQUENCE.length - 1;
    last = id;
  }

  let start = 0;
  const lunges = recipe.shots.flatMap((shot) => {
    const from = start;
    start += shot.length;
    return shot.zoom ? [Number((from + shot.zoom.at).toFixed(2))] : [];
  });
  if (lunges.length > 0) {
    add('zoom', 'reels.face-zoom', x, 0, { at: lunges.slice(0, 12).join(', '), hold: 1, fall: 0, zoom: 30 });
    link(last, 'zoom', 'video');
    [last, x] = ['zoom', x + 360];
  }
  for (const [i, slot] of recipe.texts.entries()) {
    add(`text-${i + 1}`, 'composite.text', x, 0, {
      text: `Текст ${i + 1}`, start: slot.from, end: slot.to,
      position: slot.place === 'middle' ? 'center' : slot.place,
    });
    link(last, `text-${i + 1}`, 'video');
    [last, x] = [`text-${i + 1}`, x + 360];
  }
  return { version: 1, nodes, edges };
}
