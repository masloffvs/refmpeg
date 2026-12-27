/**
 * A library (of sounds, of transition clips) as one encrypted file, so that it can lie in a public
 * repository. Every file of it is sealed with AES-256-GCM by a key that scrypt makes of the password.
 *
 * Layout: the magic line, four bytes with the length of the header, the header as JSON, the sounds.
 */
import { createCipheriv, createDecipheriv, randomBytes, scrypt } from 'node:crypto';

const MAGIC = Buffer.from('REMPPEG-SOUNDS-1\n');
/** What opens the check of a right password. */
const CHECK = 'check';
/** 64 MB and a fraction of a second per guess, which the file being public makes worth it. */
const COST = { N: 2 ** 16, r: 8, p: 1, maxmem: 128 * 1024 * 1024 };
export const MIN_PASSWORD = 12;

interface Sealed {
  iv: string;
  tag: string;
}
interface Entry extends Sealed {
  id: string;
  offset: number;
  length: number;
}
export interface PackHeader {
  salt: string;
  check: Entry;
  files: Entry[];
}

export function deriveKey(password: string, salt: string): Promise<Buffer> {
  return new Promise((done, fail) => {
    scrypt(password.normalize('NFC'), Buffer.from(salt, 'base64url'), 32, COST, (error, key) => (error ? fail(error) : done(key)));
  });
}

function sealEntry(key: Buffer, id: string, data: Buffer) {
  const iv = randomBytes(12);
  // The name is authenticated too: sounds cannot be swapped around inside the file.
  const cipher = createCipheriv('aes-256-gcm', key, iv).setAAD(Buffer.from(id));
  const body = Buffer.concat([cipher.update(data), cipher.final()]);
  return { body, iv: iv.toString('base64url'), tag: cipher.getAuthTag().toString('base64url') };
}

/** Packs with the same salt and password have the same key: one password entry opens them all. */
export async function writePack(
  sounds: ReadonlyMap<string, Buffer>,
  password: string,
  salt = randomBytes(16).toString('base64url'),
): Promise<Buffer> {
  const key = await deriveKey(password, salt);
  const bodies: Buffer[] = [];
  let offset = 0;
  const add = (id: string, data: Buffer): Entry => {
    const { body, iv, tag } = sealEntry(key, id, data);
    bodies.push(body);
    const entry = { id, iv, tag, offset, length: body.length };
    offset += body.length;
    return entry;
  };
  const header: PackHeader = { salt, check: add(CHECK, Buffer.from('remppeg')), files: [...sounds].map(([id, data]) => add(id, data)) };
  const json = Buffer.from(JSON.stringify(header));
  const length = Buffer.alloc(4);
  length.writeUInt32BE(json.length);
  return Buffer.concat([MAGIC, length, json, ...bodies]);
}

export function readPack(pack: Buffer): { header: PackHeader; bodies: Buffer } {
  if (!pack.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error('Not a sound pack');
  const start = MAGIC.length + 4;
  const end = start + pack.readUInt32BE(MAGIC.length);
  return { header: JSON.parse(pack.subarray(start, end).toString('utf8')) as PackHeader, bodies: pack.subarray(end) };
}

/** Null when the key is not the one the pack was sealed with. */
export function openEntry(bodies: Buffer, entry: Entry, key: Buffer): Buffer | null {
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(entry.iv, 'base64url'))
    .setAAD(Buffer.from(entry.id))
    .setAuthTag(Buffer.from(entry.tag, 'base64url'));
  try {
    return Buffer.concat([decipher.update(bodies.subarray(entry.offset, entry.offset + entry.length)), decipher.final()]);
  } catch {
    return null;
  }
}
