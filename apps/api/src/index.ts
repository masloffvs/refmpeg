import { createRedis, EVENTS_PATTERN, reconcile } from '@remppeg/infra';
import { MAX_CALL_BYTES, type ProjectEvent } from '@remppeg/protocol';
import { z } from 'zod';
import { app } from './app.ts';
import { dc0Idle, sendToDc0 } from './dc0-send.ts';
import { autoCleanup } from './library.ts';
import { signAsset, signJob } from './urls.ts';

interface Socket {
  projectId: string;
}

const server = Bun.serve<Socket>({
  port: Number(process.env.PORT ?? 4000),
  // Seconds. A catalogue of a provider is waited for 20, and the default of 10 would cut the answer to the editor first.
  idleTimeout: 45,
  // The files of a call over HTTP arrive in the request itself.
  maxRequestBodySize: MAX_CALL_BYTES,
  fetch(request, server) {
    const url = new URL(request.url);
    // A call waits for its render, far longer than any other request.
    if (request.method === 'POST' && /^\/api\/projects\/[^/]+\/call$/.test(url.pathname)) server.timeout(request, 255);
    // So does an agent that asked to wait for one.
    if (url.pathname === '/api/mcp') server.timeout(request, 255);
    if (url.pathname !== '/ws') return app.fetch(request);
    const projectId = url.searchParams.get('project');
    if (!z.uuid().safeParse(projectId).success) return new Response('Bad project', { status: 400 });
    if (server.upgrade(request, { data: { projectId: projectId! } })) return undefined;
    return new Response('Expected a WebSocket', { status: 426 });
  },
  websocket: {
    open(socket) {
      socket.subscribe(socket.data.projectId);
    },
    message(socket, message) {
      // Browsers cannot send protocol pings, so the client checks the link by itself.
      if (message === 'ping') socket.send('pong');
    },
  },
});

/** Each API replica relays Redis events to the sockets it holds. */
const subscriber = createRedis();
subscriber.on('pmessage', (_pattern: string, _channel: string, payload: string) => {
  const event = JSON.parse(payload) as ProjectEvent;
  const signed: ProjectEvent =
    event.type === 'job'
      ? { ...event, job: signJob(event.job) }
      : event.type === 'asset'
        ? { ...event, asset: signAsset(event.asset) }
        : event;
  server.publish(event.projectId, JSON.stringify(signed));
});
await subscriber.psubscribe(EVENTS_PATTERN);

const heal = () => reconcile().catch((error) => console.error('reconcile failed', error));
void heal();
const timer = setInterval(heal, 30_000);
/** Does nothing unless it is switched on in the editor. */
const cleaner = setInterval(() => void autoCleanup().catch((error) => console.error('cleanup failed', error)), 10 * 60_000);
/** Does nothing unless DC0 is connected in the editor. */
const sender = setInterval(() => sendToDc0(), 10_000);

async function shutdown() {
  clearInterval(timer);
  clearInterval(cleaner);
  clearInterval(sender);
  // A short round finishes; a long upload is cut off and repeated after the restart.
  await Promise.race([dc0Idle(), Bun.sleep(5000)]);
  await server.stop(true);
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

console.log(`API listening on :${server.port}`);
