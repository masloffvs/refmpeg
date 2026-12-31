import { expect, test } from 'bun:test';
import { orientationOf, photoFilter } from '../src/exif.ts';

/** The head of a JPEG whose EXIF holds one entry: the orientation. */
function jpeg(orientation: number, little: boolean): Uint8Array {
  const bytes = new Uint8Array(40);
  const view = new DataView(bytes.buffer);
  view.setUint16(0, 0xffd8);
  view.setUint16(2, 0xffe1);
  view.setUint16(4, 34);
  view.setUint32(6, 0x45786966); // "Exif", followed by two zeroes
  const tiff = 12;
  view.setUint16(tiff, little ? 0x4949 : 0x4d4d);
  view.setUint16(tiff + 2, 42, little);
  view.setUint32(tiff + 4, 8, little);
  view.setUint16(tiff + 8, 1, little);
  view.setUint16(tiff + 10, 0x0112, little);
  view.setUint16(tiff + 12, 3, little);
  view.setUint32(tiff + 14, 1, little);
  view.setUint16(tiff + 18, orientation, little);
  return bytes;
}

test('the turn of a phone photo is read from either byte order', () => {
  expect(orientationOf(jpeg(6, true))).toBe(6);
  expect(orientationOf(jpeg(8, false))).toBe(8);
});

test('anything else counts as upright', () => {
  expect(orientationOf(jpeg(9, true))).toBe(1);
  expect(orientationOf(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toBe(1);
  expect(orientationOf(jpeg(6, true).slice(0, 14))).toBe(1);
  expect(orientationOf(new Uint8Array(0))).toBe(1);
});

test('the filter turns the picture before it flattens it', () => {
  expect(photoFilter(6)).toStartWith('[0:v]transpose=clock,format=rgba,split');
  expect(photoFilter(1)).toStartWith('[0:v]format=rgba,split');
});
