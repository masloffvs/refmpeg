import type { MediaArtifact } from '@remppeg/node-sdk';

/** 75.25 → `01:15.250`; hours appear only when needed. */
export function formatTimecode(seconds: number, fraction = 3): string {
  const scale = 10 ** fraction;
  const total = Math.round(Math.max(0, seconds) * scale);
  const whole = Math.floor(total / scale);
  const [h, m, s] = [Math.floor(whole / 3600), Math.floor(whole / 60) % 60, whole % 60];
  const clock = [...(h > 0 ? [h] : []), m, s].map((part) => String(part).padStart(2, '0')).join(':');
  return fraction === 0 ? clock : `${clock}.${String(total % scale).padStart(fraction, '0')}`;
}

/** Accepts `75.5`, `1:15.5` and `0:01:15,5`. */
export function parseTimecode(text: string): number | null {
  const parts = text.trim().replace(',', '.').split(':');
  if (parts.length > 3 || parts.some((part) => !/^\d+(\.\d*)?$/.test(part))) return null;
  return parts.reduce((sum, part) => sum * 60 + Number(part), 0);
}

export function formatBytes(bytes: number): string {
  const units = ['Б', 'КБ', 'МБ', 'ГБ'];
  const power = Math.min(units.length - 1, Math.floor(Math.log2(Math.max(1, bytes)) / 10));
  const value = bytes / 1024 ** power;
  return `${value.toLocaleString('ru', { maximumFractionDigits: value < 10 ? 1 : 0 })} ${units[power]}`;
}

export const formatNumber = (value: number) =>
  value.toLocaleString('ru', { maximumFractionDigits: 4, useGrouping: false });

const relative = new Intl.RelativeTimeFormat('ru', { numeric: 'auto' });
export function formatAgo(iso: string): string {
  const seconds = (Date.now() - new Date(iso).getTime()) / 1000;
  if (seconds < 60) return 'только что';
  if (seconds < 3600) return relative.format(-Math.floor(seconds / 60), 'minute');
  if (seconds < 86_400) return relative.format(-Math.floor(seconds / 3600), 'hour');
  return relative.format(-Math.floor(seconds / 86_400), 'day');
}

const plurals = new Intl.PluralRules('ru');
export function plural(count: number, one: string, few: string, many: string): string {
  const form = plurals.select(count);
  return `${count} ${form === 'one' ? one : form === 'few' ? few : many}`;
}

export function describeMedia({ info }: MediaArtifact): string[] {
  const facts: string[] = [];
  if (info.width && info.height) facts.push(`${info.width}×${info.height}`);
  if (info.duration) facts.push(formatTimecode(info.duration, 1));
  if (info.fps && info.duration) facts.push(`${Math.round(info.fps * 100) / 100} fps`);
  const codecs = [info.videoCodec, info.audioCodec].filter(Boolean).join(' + ');
  if (codecs) facts.push(codecs);
  facts.push(formatBytes(info.size));
  return facts;
}
