import type { MediaFile } from '@remppeg/node-sdk';

/** yuv420p cannot hold odd dimensions. */
export const EVEN = 'scale=trunc(iw/2)*2:trunc(ih/2)*2';

export const even = (value: number) => Math.max(2, Math.round(value / 2) * 2);

export type Fit = 'contain' | 'cover' | 'stretch';

export function fitFilter(width: number, height: number, fit: Fit, background = '0x000000') {
  const [w, h] = [even(width), even(height)];
  switch (fit) {
    case 'contain':
      return `scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2:color=${background},setsar=1`;
    case 'cover':
      return `scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h},setsar=1`;
    case 'stretch':
      return `scale=${w}:${h},setsar=1`;
  }
}

/** Audio chain for input `index`; clips without sound get silence of the same length. */
export function audioChain(clip: MediaFile, index: number, label: string): string {
  const format = 'aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo';
  if (clip.info.hasAudio) return `[${index}:a]${format}[${label}]`;
  const duration = (clip.info.duration ?? 0).toFixed(3);
  return `anullsrc=r=48000:cl=stereo,atrim=duration=${duration},${format}[${label}]`;
}

/** atempo only accepts 0.5 and up, so slow-downs are chained. */
export function tempoFilter(factor: number): string {
  const chain: number[] = [];
  let rest = factor;
  while (rest < 0.5) {
    chain.push(0.5);
    rest /= 0.5;
  }
  chain.push(rest);
  return chain.map((f) => `atempo=${f.toFixed(5)}`).join(',');
}
