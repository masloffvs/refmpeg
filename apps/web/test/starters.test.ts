import { expect, test } from 'bun:test';
import { graphSchema, nodeIssues } from '@remppeg/node-sdk';
import { registry } from '@remppeg/nodes';
import { starterGraph, starters } from '../src/home/starters.ts';

for (const { id } of starters) {
  test(`starter ${id} is ready once a video is selected`, () => {
    const graph = graphSchema.parse(starterGraph(id));
    const source = graph.nodes[0]!;
    expect(source.type).toBe('source.video');
    source.params.asset = crypto.randomUUID();
    expect(graph.nodes.flatMap((node) => nodeIssues(registry, graph, node))).toEqual([]);
    expect(graph.edges).toHaveLength(graph.nodes.length - 1);
  });
}

test('the portrait starter fills a vertical HD frame', () => {
  const resize = starterGraph('portrait').nodes.find((node) => node.type === 'video.resize');
  expect(resize?.params).toMatchObject({ width: 1080, height: 1920, fit: 'cover' });
});
