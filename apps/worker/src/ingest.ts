import { mkdir, rm } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { NodeError, type MediaInfo, type MediaKind } from '@remppeg/node-sdk';
import { characterPhotos, db, mediaAssets, publishAsset, storage, type AssetRow } from '@remppeg/infra';
import { eq } from 'drizzle-orm';
import { describeFile } from './artifacts.ts';
import { orientationOf, photoFilter } from './exif.ts';
import { probe, runFFmpeg } from './ffmpeg-runner.ts';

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

export async function failPhoto(id: string, message: string): Promise<void> {
  await db.update(characterPhotos).set({ status: 'error', errorMessage: message }).where(eq(characterPhotos.id, id));
}

/**
 * Turns an uploaded photo of a character into what models are sent: an upright JPEG of a moderate
 * size on white. A request carries a dozen of these, and phone photos would not fit into it.
 */
export async function ingestPhoto(id: string, signal: AbortSignal): Promise<void> {
  const [photo] = await db.select().from(characterPhotos).where(eq(characterPhotos.id, id));
  if (!photo || photo.status === 'ready') return;
  const dir = `/tmp/photo-${id}`;
  try {
    await mkdir(dir, { recursive: true });
    const path = join(dir, `source${extname(photo.s3Key)}`);
    await storage.download(photo.s3Key, path);
    const info = await probe(path, { signal, untrusted: true });
    if (detectKind(info) !== 'image') throw new NodeError('Нужна картинка: JPG, PNG или WebP');
    const picture = join(dir, 'photo.jpg');
    const orientation = orientationOf(new Uint8Array(await Bun.file(path).slice(0, 256 * 1024).arrayBuffer()));
    await runFFmpeg(
      {
        // The turn is applied by the filter, so that no version of ffmpeg does it a second time.
        args: ['-noautorotate', '-i', path, '-filter_complex', photoFilter(orientation), '-frames:v', '1', '-q:v', '3', picture],
        expectedDuration: null, inputPaths: [], progress: [0, 0],
      },
      { signal, durationOf: () => null, onProgress: () => {} },
    );
    const base = photo.s3Key.slice(0, photo.s3Key.lastIndexOf('/'));
    const artifact = await describeFile({ path: picture, kind: 'image', dir, signal, prefix: `${base}/photo` });
    const [saved] = await db
      .update(characterPhotos)
      .set({ status: 'ready', artifact, s3Key: artifact.s3Key, errorMessage: null })
      .where(eq(characterPhotos.id, id))
      .returning();
    // Deleted while it was being prepared: the files just made have nothing that names them.
    if (!saved) return void (await storage.removePrefix(`${base}/`));
    // Only the prepared picture is used from here on.
    await storage.remove(photo.s3Key);
  } catch (error) {
    if (!(error instanceof NodeError)) throw error;
    await failPhoto(id, error.message);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
