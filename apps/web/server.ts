/** Static server of the web container. The gateway in front of it routes /api, /ws and files. */
import { join, normalize } from 'node:path';

const ROOT = join(import.meta.dir, 'dist');

const server = Bun.serve({
  port: Number(process.env.PORT ?? 3000),
  async fetch(request) {
    const path = normalize(decodeURIComponent(new URL(request.url).pathname));
    const file = Bun.file(join(ROOT, path));
    if (path !== '/' && path !== '\\' && (await file.exists())) {
      const immutable = path.startsWith('/assets/');
      return new Response(file, {
        headers: { 'cache-control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache' },
      });
    }
    // Client-side routes all start from the same document.
    return new Response(Bun.file(join(ROOT, 'index.html')), {
      headers: { 'cache-control': 'no-cache' },
    });
  },
});

console.log(`Web listening on :${server.port}`);
