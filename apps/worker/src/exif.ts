/**
 * Phones store a photo as the sensor saw it and write how to turn it into its EXIF. Not every
 * ffmpeg reads that from a still picture, so it is read here.
 */

/** The EXIF orientation of a JPEG, 1 to 8. Anything else, or anything broken, counts as upright. */
export function orientationOf(bytes: Uint8Array): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 4 || view.getUint16(0) !== 0xffd8) return 1;
  let at = 2;
  while (at + 4 <= bytes.length && bytes[at] === 0xff) {
    const marker = bytes[at + 1]!;
    // The picture itself begins: whatever describes it was before.
    if (marker === 0xda) return 1;
    const length = view.getUint16(at + 2);
    const tiff = at + 10;
    if (marker === 0xe1 && tiff + 8 <= bytes.length && view.getUint32(at + 4) === 0x45786966) {
      const little = view.getUint16(tiff) === 0x4949;
      const directory = tiff + view.getUint32(tiff + 4, little);
      if (directory + 2 > bytes.length) return 1;
      const entries = view.getUint16(directory, little);
      for (let i = 0; i < entries; i++) {
        const entry = directory + 2 + i * 12;
        if (entry + 12 > bytes.length) return 1;
        if (view.getUint16(entry, little) !== 0x0112) continue;
        const value = view.getUint16(entry + 8, little);
        return value >= 1 && value <= 8 ? value : 1;
      }
      return 1;
    }
    at += 2 + length;
  }
  return 1;
}

/** The ffmpeg filters that undo each orientation. */
const TURN: Record<number, string[]> = {
  2: ['hflip'],
  3: ['hflip', 'vflip'],
  4: ['vflip'],
  5: ['transpose=cclock_flip'],
  6: ['transpose=clock'],
  7: ['transpose=clock_flip'],
  8: ['transpose=cclock'],
};

const LONG_SIDE = 2048;

/** Upright, at most `LONG_SIDE` long, and on white: a JPEG has no transparency. */
export function photoFilter(orientation: number): string {
  const fit = `scale='min(${LONG_SIDE},iw)':'min(${LONG_SIDE},ih)':force_original_aspect_ratio=decrease`;
  return [
    `[0:v]${[...(TURN[orientation] ?? []), 'format=rgba', 'split'].join(',')}[sheet][photo]`,
    '[sheet]drawbox=color=white:t=fill:replace=1[white]',
    `[white][photo]overlay=format=auto,${fit},format=yuvj420p`,
  ].join(';');
}
