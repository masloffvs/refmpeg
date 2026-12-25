import type { AssetDTO } from '@remppeg/protocol';
import { publishEvent } from './redis.ts';
import type { AssetRow } from './schema.ts';

export const toAssetDTO = (row: AssetRow): AssetDTO => ({
  id: row.id,
  projectId: row.projectId,
  name: row.name,
  status: row.status,
  kind: row.kind,
  artifact: row.metadataJson,
  error: row.errorMessage,
  size: row.size,
  createdAt: row.createdAt.toISOString(),
});

export const publishAsset = (row: AssetRow) =>
  publishEvent({ type: 'asset', projectId: row.projectId, asset: toAssetDTO(row) });
