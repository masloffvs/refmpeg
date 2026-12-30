import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  connectDisk, disconnectDisk, filePath, findFile, listDisk, listDisks, primaryDisk, removeFromDisks, setPrimary, writeToDisk,
} from '../src/volumes.ts';

describe('extra disks', () => {
  let root: string;
  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'disks-'));
    await mkdir(join(root, 'data1'));
    await mkdir(join(root, 'data2'));
    await mkdir(join(root, '.hidden'));
  });
  afterAll(() => rm(root, { recursive: true, force: true }));

  test('folders are offered and used once connected', async () => {
    expect((await listDisks(root)).map((disk) => [disk.name, disk.connected, disk.mounted])).toEqual([['data1', false, false], ['data2', false, false]]);
    await expect(setPrimary('data1', root)).rejects.toThrow('подключите');
    await expect(connectDisk('nope', root)).rejects.toThrow('нет на сервере');
    await connectDisk('data1', root);
    await connectDisk('data2', root);
    await setPrimary('data2', root);
    expect(await primaryDisk(root)).toBe('data2');
    await setPrimary('data1', root);
    expect((await listDisks(root)).map((disk) => disk.primary)).toEqual([true, false]);
    await setPrimary(null, root);
    expect(await primaryDisk(root)).toBeNull();
    expect((await listDisks(root))[0]!.total).toBeGreaterThan(0);
  });

  test('a file is found where it was written, and a prefix removes a folder or one file', async () => {
    await writeToDisk('data1', 'projects/p/assets/a/source.mp4', new Blob(['video']), root);
    await writeToDisk('data1', 'artifacts/ab/abc.png', new Blob(['png']), root);
    await writeToDisk('data2', 'artifacts/ab/abc.thumb.webp', async (path) => void (await Bun.write(path, 'thumb')), root);
    expect((await findFile('artifacts/ab/abc.thumb.webp', root))?.disk).toBe('data2');
    expect((await listDisk('data1', root)).map((file) => [file.key, file.size]).sort()).toEqual([['artifacts/ab/abc.png', 3], ['projects/p/assets/a/source.mp4', 5]]);
    await expect(disconnectDisk('data1', root)).rejects.toThrow('ещё есть файлы');
    await removeFromDisks('projects/p/assets/', root);
    await removeFromDisks('artifacts/ab/abc.png', root);
    expect(await findFile('projects/p/assets/a/source.mp4', root)).toBeNull();
    expect(await listDisk('data1', root)).toEqual([]);
    await disconnectDisk('data1', root);
    expect((await listDisks(root))[0]!.connected).toBeFalse();
  });

  test('a key never leads out of the folder of a disk', () => {
    for (const key of ['../x', 'a/../../x', '/etc/passwd', 'a\\b', '']) expect(() => filePath(root, 'data1', key)).toThrow();
  });
});
