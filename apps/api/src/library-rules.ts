/** The rules of the media library, apart from the database and the storage so that they can be tested. */

export interface StoredObject {
  key: string;
  size: number;
  modified: number;
  disk: string | null;
}

/** Everything that belongs to one thing a person would call a file: the file, its thumbnail, its proxy. */
export interface Group {
  id: string;
  source: 'upload' | 'render';
  /** What starts the key of every file of the group. */
  base: string;
  files: StoredObject[];
  /** The file itself, when it is still there. */
  main: StoredObject | null;
  thumb: StoredObject | null;
  size: number;
  modified: number;
}

const UPLOAD = /^(projects\/[^/]+\/assets\/([^/]+)\/)(.+)$/;
const RENDER = /^(artifacts\/[^/]+\/([^/.]+))(\..+)$/;

export function groupFiles(files: readonly StoredObject[]): Group[] {
  const groups = new Map<string, Group>();
  for (const file of files) {
    const upload = UPLOAD.exec(file.key);
    const render = upload ? null : RENDER.exec(file.key);
    if (!upload && !render) continue;
    const source = upload ? 'upload' : 'render';
    const id = `${source}:${(upload ?? render)![2]}`;
    let group = groups.get(id);
    if (!group) {
      group = { id, source, base: upload ? upload[1]! : `${render![1]}.`, files: [], main: null, thumb: null, size: 0, modified: 0 };
      groups.set(id, group);
    }
    group.files.push(file);
    // A file that lies on two disks at once is counted on both: both take room.
    group.size += file.size;
    group.modified = Math.max(group.modified, file.modified);
    const rest = upload ? upload[3]! : render![3]!;
    if (/(^derived|^)\.thumb\.webp$/.test(rest)) group.thumb = file;
    else if (upload ? rest.startsWith('source.') : !rest.startsWith('.preview.')) group.main = file;
  }
  return [...groups.values()];
}

/** What the rules need to know about a group. */
export interface Judged {
  id: string;
  source: 'upload' | 'render';
  size: number;
  modified: number;
  disk: string | null;
  /** An upload that is on a canvas, or a render that a node shows as its result now. */
  used: boolean;
  /** A render in progress reads or writes it. */
  busy: boolean;
}

export interface Cleanup {
  renders: boolean;
  uploads: boolean;
  olderThanDays: number;
  /** Renders that nodes show now stay. */
  keepUsed: boolean;
}

const DAY = 24 * 60 * 60 * 1000;

/** Uploads that are on a canvas are never cleaned up: only a person who picks them can delete them. */
export function selectForCleanup<T extends Judged>(items: readonly T[], rules: Cleanup, now: number): T[] {
  return items.filter((item) => {
    if (item.busy || now - item.modified < rules.olderThanDays * DAY) return false;
    if (item.source === 'render') return rules.renders && !(rules.keepUsed && item.used);
    return rules.uploads && !item.used;
  });
}

/**
 * What the automatic cleanup removes: renders that no node shows, those past their age, and then
 * the oldest ones until the disk that takes new files has the room it was promised.
 */
export function planAutoCleanup<T extends Judged>(
  items: readonly T[],
  { days, minFree }: { days: number; minFree: number },
  target: { disk: string | null; free: number },
  now: number,
): T[] {
  const spare = items
    .filter((item) => item.source === 'render' && !item.used && !item.busy)
    .sort((a, b) => a.modified - b.modified);
  const chosen = new Set(days > 0 ? spare.filter((item) => now - item.modified >= days * DAY) : []);
  let free = target.free + [...chosen].filter((item) => item.disk === target.disk).reduce((sum, item) => sum + item.size, 0);
  for (const item of spare) {
    if (free >= minFree) break;
    // Fresh results are spared even when room runs short: somebody is likely working with them.
    if (chosen.has(item) || item.disk !== target.disk || now - item.modified < 60 * 60 * 1000) continue;
    chosen.add(item);
    free += item.size;
  }
  return [...chosen];
}
