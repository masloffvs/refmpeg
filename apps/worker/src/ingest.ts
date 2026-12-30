import { mkdir, rm } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { NodeError, type MediaInfo, type MediaKind } from '@remppeg/node-sdk';
import { db, mediaAssets, publishAsset, storage, type AssetRow } from '@remppeg/infra';
import { eq } from 'drizzle-orm';
import { describeFile } from './artifacts.ts';
import { probe } from './ffmpeg-runner.ts';

export function detectKind(info: MediaInfo): MediaKind {
  if (/(_pipe|image2)$/.test(info.format)) return 'image';
  if (info.hasVideo) return 'video';
  if (info.hasAudio) return 'audio';
  throw new NodeError('В файле нет ни видео, ни звука');
}

async function save(id: string, values: Partial<AssetRow>): Promise<void> {
  const [row] = await db.update(mediaAssets).set(values).where(eq(mediaAssets.id, id)).returning();
  if (row) await publishAsset(row);
}

export const failAsset = (id: string, message: string) =>
  save(id, { status: 'error', errorMessage: message });

/** Probes an upload, hashes it and prepares a thumbnail plus a proxy when browsers need one. */
export async function ingestAsset(id: string, signal: AbortSignal): Promise<void> {
  const [asset] = await db.select().from(mediaAssets).where(eq(mediaAssets.id, id));
  if (!asset || asset.status === 'ready') return;
  const dir = `/tmp/asset-${id}`;
  try {
    await mkdir(dir, { recursive: true });
    const path = join(dir, `source${extname(asset.s3Key)}`);
    await storage.download(asset.s3Key, path);
    const info = await probe(path, { signal, untrusted: true });
    const kind = detectKind(info);
    const artifact = await describeFile({
      path, kind, dir, signal, info,
      s3Key: asset.s3Key,
      prefix: asset.s3Key.slice(0, asset.s3Key.lastIndexOf('/')) + '/derived',
    });
    await save(id, {
      status: 'ready',
      kind,
      mimeType: artifact.mimeType,
      duration: info.duration,
      width: info.width,
      height: info.height,
      fps: info.fps,
      metadataJson: artifact,
      errorMessage: null,
    });
    // The upload is usable either way, so a disk that refuses it is only worth a line in the log.
    await storage.settle(asset.s3Key).catch((error) => console.error(`upload ${id} stays on the system disk`, error));
  } catch (error) {
    if (!(error instanceof NodeError)) throw error;
    await failAsset(id, error.message);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
