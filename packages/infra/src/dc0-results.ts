/** Which results of a run go to DC0. Nothing here reads the database. */
import type { Artifact } from '@remppeg/node-sdk';
import { sha256 } from '@remppeg/node-sdk/hash';
import type { JobRow } from './schema.ts';

/** The same bytes of the same node are sent once; a forced render that came out different is new. */
export const renderKey = (projectId: string, nodeId: string, output: string, artifact: Artifact) =>
  sha256(JSON.stringify([projectId, nodeId, output, artifact.hash]));

/** What a run rendered and no other node of it used: the results, without the steps on the way. */
export function finalOutputs(rows: readonly Pick<JobRow, 'id' | 'dependsOn' | 'draft' | 'status' | 'outputsJson' | 'projectId' | 'nodeId' | 'nodeType' | 'finishedAt'>[]) {
  const used = new Set(rows.flatMap((row) => row.dependsOn));
  return rows
    .filter((row) => !row.draft && !used.has(row.id) && (row.status === 'completed' || row.status === 'cached'))
    .flatMap((row) => Object.entries(row.outputsJson ?? {})
      .filter(([, artifact]) => artifact.kind !== 'character')
      .map(([output, artifact]) => ({ row, output, artifact })));
}
