import { extname, join } from 'node:path';
import type { MediaArtifact, MediaInfo, MediaKind } from '@remppeg/node-sdk';
import { storage } from '@remppeg/infra';
import { probe, runFFmpeg } from './ffmpeg-runner.ts';
import { isBrowserPlayable } from './playable.ts';

export const MIME: Record<string, string> = {
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime', '.mkv': 'video/x-matroska',
  '.flac': 'audio/flac', '.m4a': 'audio/mp4', '.mp3': 'audio/mpeg', '.wav': 'audio/wav',
  '.ogg': 'audio/ogg', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.gif': 'image/gif',
};

export async function hashFile(path: string): Promise<string> {
  const hasher = new Bun.CryptoHasher('sha256');
  for await (const chunk of Bun.file(path).stream()) hasher.update(chunk);
  return hasher.digest('hex');
}

interface DescribeOptions {
  path: string;
  kind: MediaKind;
  dir: string;
  signal: AbortSignal;
  info?: MediaInfo;
  /** Uploads already have a key; rendered files get a content-addressed one. */
  s3Key?: string;
  /** Prefix for the thumbnail and the proxy. */
  prefix?: string;
}

/** Probe + thumbnail + proxy + upload: turns a local file into something edges can carry. */
export async function describeFile(options: DescribeOptions): Promise<MediaArtifact> {
  const { path, kind, dir, signal } = options;
  const extension = extname(path).toLowerCase();
  const [hash, info] = await Promise.all([
    hashFile(path),
    options.info ?? probe(path, { signal }),
  ]);
  const base = options.prefix ?? `artifacts/${hash.slice(0, 2)}/${hash}`;
  const s3Key = options.s3Key ?? `${base}${extension}`;
  const thumbKey = `${base}.thumb.webp`;
  const previewKey = isBrowserPlayable(kind, extension, info)
    ? null
    : `${base}.preview.${{ video: 'mp4', audio: 'm4a', image: 'png' }[kind]}`;
  const artifact: MediaArtifact = {
    kind, hash, s3Key, info, thumbKey, previewKey,
    mimeType: MIME[extension] ?? 'application/octet-stream',
  };

  const run = (args: string[]) =>
    runFFmpeg(
      { args, expectedDuration: null, inputPaths: [], progress: [0, 0] },
      { signal, durationOf: () => null, onProgress: () => {} },
    );
  const thumbPath = join(dir, `${hash}.thumb.webp`);
  const makeThumb = async () => {
    if (kind === 'audio') {
      const wave = "aformat=channel_layouts=mono,showwavespic=s=640x200:colors=0xffffff:scale=sqrt";
      await run(['-i', path, '-filter_complex', wave, '-frames:v', '1', thumbPath]);
    } else {
      const at = kind === 'video' ? Math.min(1, (info.duration ?? 0) * 0.1) : 0;
      const fit = "scale='min(640,iw)':-2";
      // No seek at all for a picture: after `-ss 0` a single JPEG frame is gone and the encoder fails.
      const seek = at > 0 ? ['-ss', at.toFixed(3)] : [];
      await run([...seek, '-i', path, '-frames:v', '1', '-vf', fit, '-q:v', '80', thumbPath]);
    }
    await storage.upload(thumbPath, thumbKey, 'image/webp');
  };
  const makePreview = async () => {
    if (!previewKey) return;
    const previewPath = join(dir, `${hash}.preview${extname(previewKey)}`);
    const args = {
      video: [
        '-vf', "scale='trunc(min(1280,iw)/2)*2':-2", '-c:v', 'libx264', '-preset', 'veryfast',
        '-crf', '23', '-pix_fmt', 'yuv420p', '-g', '30', '-c:a', 'aac', '-movflags', '+faststart',
      ],
      audio: ['-vn', '-c:a', 'aac', '-b:a', '192k'],
      image: ['-frames:v', '1'],
    }[kind];
    await run(['-i', path, ...args, previewPath]);
    await storage.upload(previewPath, previewKey, MIME[extname(previewKey)]!);
  };

  await Promise.all([
    makeThumb(),
    makePreview(),
    options.s3Key ? undefined : storage.upload(path, s3Key, artifact.mimeType),
  ]);
  return artifact;
}

