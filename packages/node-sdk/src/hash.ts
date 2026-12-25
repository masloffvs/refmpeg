import { createHash } from 'node:crypto';

/** JSON with sorted keys, so equal values always serialize to equal bytes. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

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
