/**
 * Starts a stand-in for the AI providers inside the api container. The stack has to be started with
 * `PROVIDERS_URL=http://api:18090`, or its requests would go to the real ones.
 */
import { resolve } from 'node:path';
import { fixture } from '../fixture.ts';

export interface MockEvent {
  event: 'ready' | 'submit' | 'upload' | 'initiate' | 'cancel' | 'refused' | 'limited' | 'outage' | 'flaky';
  provider?: string;
  route?: string;
  model?: string;
  id?: string;
  key?: string;
  size?: number;
  type?: string;
  leaked?: boolean;
  input?: any;
  format?: any;
}
export interface Mock {
  events: MockEvent[];
  stop(): Promise<unknown>;
}

/** Null when the stack talks to the real providers. */
export async function startMock(): Promise<Mock | null> {
  const target = await Bun.$`docker compose exec -T api printenv PROVIDERS_URL`.quiet().nothrow().text();
  if (target.trim() !== 'http://api:18090') return null;

  const [clip, one, two, voice] = await Promise.all([
    fixture('mock.mp4', '-f lavfi -i testsrc2=s=320x180:r=24:d=1 -f lavfi -i sine=d=1 -c:v libx264 -preset veryfast -pix_fmt yuv420p -c:a aac -shortest -movflags +faststart'),
    fixture('mock1.png', '-f lavfi -i testsrc=s=256x256 -frames:v 1'),
    fixture('mock2.png', '-f lavfi -i testsrc=s=128x64 -frames:v 1'),
    fixture('mock.mp3', '-f lavfi -i sine=d=1 -c:a libmp3lame'),
  ]);
  const base64 = async (file: File) => Buffer.from(await file.arrayBuffer()).toString('base64');
  const media = {
    'clip.mp4': await base64(clip), 'one.png': await base64(one), 'two.png': await base64(two), 'voice.mp3': await base64(voice),
  };
  const catalog = await Bun.file(resolve(import.meta.dir, 'catalog.json')).text();
  const code = await Bun.file(resolve(import.meta.dir, 'server.js')).text();
  const source = `const CATALOG = ${catalog};\nconst MEDIA = ${JSON.stringify(media)};\n${code}`;

  // Without a terminal nothing tells the process that the test is gone, so it also has a time limit.
  const server = Bun.spawn(
    ['docker', 'compose', 'exec', '-T', 'api', 'timeout', '600', 'bun', 'run', '-', 'mock-providers'],
    { stdin: new Blob([source]), stdout: 'pipe', stderr: 'inherit' },
  );
  const events: MockEvent[] = [];
  let closed = false;
  void (async () => {
    let tail = '';
    for await (const chunk of server.stdout) {
      const lines = (tail + Buffer.from(chunk).toString()).split('\n');
      tail = lines.pop()!;
      for (const line of lines) if (line.startsWith('{')) events.push(JSON.parse(line) as MockEvent);
    }
    closed = true;
  })();
  while (events.length === 0) {
    if (closed) throw new Error('The stand-in for the providers did not start');
    await Bun.sleep(50);
  }
  return {
    events,
    async stop() {
      // Killing the client leaves the process inside the container running.
      const script = "for (const p of require('fs').readdirSync('/proc')) { try { if (/^\\d+$/.test(p) && p != process.pid && require('fs').readFileSync('/proc/' + p + '/cmdline', 'utf8').includes('mock-' + 'providers')) process.kill(+p) } catch {} }";
      await Bun.$`docker compose exec -T api bun -e ${script}`.quiet().nothrow();
      server.kill();
    },
  };
}
