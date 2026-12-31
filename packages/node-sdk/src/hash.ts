import { createHash } from 'node:crypto';
import { canonicalJson } from './json.ts';

export { canonicalJson };

export const sha256 = (data: string) => createHash('sha256').update(data).digest('hex');

export const scalarHash = (value: number | string) => sha256(`${typeof value}:${value}`);

/**
 * The cache key: `hash(nodeId + params + inputFileHashes)`. Input hashes are content hashes,
 * so an upstream node that re-renders to identical bytes does not invalidate anything below it.
 */
export const computeInputHash = (parts: {
  nodeType: string;
  version: number;
  params: Readonly<Record<string, unknown>>;
  inputs: Readonly<Record<string, string>>;
}) => sha256(canonicalJson(parts));
