import type { MediaInfo, MediaKind } from '@remppeg/node-sdk';

/** Can Chrome, Firefox and Safari all play this file as is? */
export function isBrowserPlayable(kind: MediaKind, extension: string, info: MediaInfo): boolean {
  if (kind === 'image') return ['.png', '.jpg', '.jpeg', '.webp', '.gif'].includes(extension);
  if (kind === 'audio') return ['.flac', '.m4a', '.mp3', '.wav'].includes(extension);
  const audioOk = info.audioCodec === null || ['aac', 'mp3', 'opus', 'vorbis'].includes(info.audioCodec);
  if (!audioOk) return false;
  if (extension === '.mp4') return info.videoCodec === 'h264' && info.pixelFormat === 'yuv420p';
  return extension === '.webm' && ['vp8', 'vp9'].includes(info.videoCodec ?? '');
}
