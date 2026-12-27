import { S3Client, type S3FilePresignOptions } from 'bun';
import { env } from './env.ts';

const client = new S3Client({
  endpoint: env.S3_ENDPOINT,
  bucket: env.S3_BUCKET,
  accessKeyId: env.S3_ACCESS_KEY,
  secretAccessKey: env.S3_SECRET_KEY,
  region: 'us-east-1',
});

/**
 * Signed links leave without a host, so they work at whatever address the editor is opened.
 * The gateway puts the host of S3_ENDPOINT back, because the signature covers it.
 */
function presign(key: string, options: S3FilePresignOptions): string {
  const { pathname, search } = new URL(client.presign(key, options));
  return pathname + search;
}

const URL_TTL = 12 * 60 * 60;
/** Handing out the same URL for a while lets the browser keep its video buffers and cache. */
const signed = new Map<string, { url: string; expires: number }>();

export const storage = {
  exists: (key: string) => client.exists(key),
  size: async (key: string) => (await client.stat(key)).size,

  /** Streams to disk, so file size is not limited by memory. */
  async download(key: string, path: string): Promise<void> {
    const sink = Bun.file(path).writer();
    for await (const chunk of client.file(key).stream()) {
      sink.write(chunk);
      await sink.flush();
    }
    await sink.end();
  },

  async upload(path: string, key: string, type: string): Promise<void> {
    await client.write(key, Bun.file(path), { type });
  },

  async put(key: string, body: Blob): Promise<void> {
    await client.write(key, body, { type: body.type || 'application/octet-stream' });
  },

  async removePrefix(prefix: string): Promise<void> {
    for (;;) {
      const page = await client.list({ prefix, maxKeys: 500 });
      const keys = page.contents?.map((object) => object.key) ?? [];
      if (keys.length === 0) return;
      await Promise.all(keys.map((key) => client.delete(key)));
    }
  },

  uploadUrl: (key: string) => presign(key, { method: 'PUT', expiresIn: URL_TTL }),

  url(key: string): string {
    const now = Date.now();
    const known = signed.get(key);
    if (known && known.expires - now > (URL_TTL * 1000) / 2) return known.url;
    if (signed.size > 5000) signed.clear();
    const url = presign(key, { expiresIn: URL_TTL });
    signed.set(key, { url, expires: now + URL_TTL * 1000 });
    return url;
  },

  downloadUrl: (key: string, filename: string) =>
    presign(key, {
      expiresIn: 5 * 60,
      contentDisposition: `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
    }),
};
