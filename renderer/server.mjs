/**
 * Renders uploaded Remotion projects for the workers. It runs other people's code, so it holds no
 * secrets and sits in a network of its own; see compose.yaml.
 */
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync } from 'node:fs';
import { mkdir, readdir, rm, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { getCompositions, makeCancelSignal, renderMedia, renderStill, selectComposition } from '@remotion/renderer';
import { CACHE, prepare, ProjectError, ready } from './project.mjs';
import { startProxy } from './proxy.mjs';

const JOBS = join(CACHE, 'jobs');
const MAX_BYTES = 6 * 1024 * 1024 * 1024;
/** Tabs of the browser that draw frames at the same time. */
const CONCURRENCY = Number(process.env.RENDERER_CONCURRENCY) || 2;
const browser = {
  port: 3100,
  timeoutInMilliseconds: 90_000,
  logLevel: 'warn',
  ...(process.env.BROWSER ? { browserExecutable: process.env.BROWSER } : {}),
};

/** One browser task at a time: they share the port and the memory. */
let line = Promise.resolve();
const inTurn = (task) => {
  const result = line.then(task);
  line = result.catch(() => {});
  return result;
};

const jobs = new Map();

/** The defaults of the manifest, so that compositions can be listed with something sensible. */
const sampleProps = (manifest) => ({
  ...Object.fromEntries(
    Object.entries(manifest.inputs ?? {})
      .filter(([, input]) => input && 'default' in input)
      .map(([name, input]) => [name, input.default]),
  ),
  remppeg: { width: null, height: null, fps: null, durationInFrames: null, transparent: false, media: {} },
});

async function listCompositions(serveUrl, manifest) {
  try {
    const found = await getCompositions(serveUrl, { ...browser, inputProps: sampleProps(manifest) });
    return found.map(({ id, width, height, fps, durationInFrames }) => ({ id, width, height, fps, durationInFrames }));
  } catch (error) {
    throw new ProjectError(`Проект не запускается в браузере:\n${String(error.message).slice(0, 1500)}`);
  }
}

const even = (value) => Math.max(2, Math.round(value / 2) * 2);

async function render(job, { project, outputs, props, size, media }, signal) {
  const info = await ready(project);
  if (!info) throw new Error('project is gone');
  const { serveUrl } = info;
  // Files sit next to the bundle, where `staticFile()` finds them.
  const shelf = join(serveUrl, 'public', '__inputs', job.id);
  await mkdir(shelf, { recursive: true });
  try {
    const paths = {};
    for (const [name, file] of Object.entries(media)) {
      await pipeline(createReadStream(join(job.dir, file.file)), createWriteStream(join(shelf, file.file)));
      paths[name] = `__inputs/${job.id}/${file.file}`;
    }
    const about = Object.fromEntries(Object.entries(media).map(([name, { info }]) => [name, info]));
    for (const [index, output] of outputs.entries()) {
      signal.throwIfAborted();
      const report = (share) => (job.progress = ((index + share) / outputs.length) * 100);
      const asked = {
        width: size.width, height: size.height, fps: size.fps,
        durationInFrames: size.duration && size.fps ? Math.max(1, Math.round(size.duration * size.fps)) : null,
      };
      const inputProps = { ...props, ...paths, remppeg: { ...asked, transparent: output.transparent, media: about } };
      const chosen = await selectComposition({ ...browser, serveUrl, id: output.composition, inputProps });
      const fps = size.fps ?? chosen.fps;
      const composition = {
        ...chosen,
        fps,
        width: even(size.width ?? chosen.width),
        height: even(size.height ?? chosen.height),
        // Another frame rate keeps the length in seconds.
        durationInFrames: Math.max(1, Math.round(size.duration ? size.duration * fps : (chosen.durationInFrames / chosen.fps) * fps)),
      };
      const { width, height, durationInFrames } = composition;
      Object.assign(inputProps.remppeg, { width, height, fps, durationInFrames });
      const { cancelSignal, cancel } = makeCancelSignal();
      signal.addEventListener('abort', cancel, { once: true });
      const common = { ...browser, serveUrl, composition, inputProps, cancelSignal };

      if (output.type === 'image') {
        const file = `${output.name}.png`;
        await renderStill({ ...common, imageFormat: 'png', frame: Math.min(output.frame ?? 0, durationInFrames - 1), output: join(job.dir, file) });
        job.files[output.name] = file;
      } else {
        const [file, format] =
          output.type === 'audio'
            ? [`${output.name}.wav`, { codec: 'wav' }]
            : output.transparent
              // ProRes 4444 is what keeps the alpha channel through ffmpeg.
              ? [`${output.name}.mov`, { codec: 'prores', proResProfile: '4444', pixelFormat: 'yuva444p10le', imageFormat: 'png' }]
              : [`${output.name}.mp4`, { codec: 'h264', crf: 16, pixelFormat: 'yuv420p', colorSpace: 'bt709' }];
        await renderMedia({
          ...common, ...format,
          outputLocation: join(job.dir, file),
          concurrency: CONCURRENCY,
          offthreadVideoCacheSizeInBytes: 256 * 1024 * 1024,
          onProgress: ({ progress }) => report(progress),
        });
        job.files[output.name] = file;
      }
      report(1);
    }
  } finally {
    await rm(shelf, { recursive: true, force: true });
  }
}

function start(job, spec) {
  job.state = 'queued';
  const controller = new AbortController();
  job.cancel = () => controller.abort();
  void inTurn(async () => {
    if (controller.signal.aborted) return;
    job.state = 'running';
    await render(job, spec, controller.signal);
    job.state = 'done';
  }).catch((error) => {
    job.state = 'error';
    job.error = String(error.message ?? error).slice(0, 2000);
    console.error(`job ${job.id}`, error);
  });
}

async function sweep() {
  for (const name of await readdir(JOBS).catch(() => [])) {
    if (Date.now() - (await stat(join(JOBS, name))).mtimeMs < 6 * 3600_000 || jobs.get(name)?.state === 'running') continue;
    jobs.delete(name);
    await rm(join(JOBS, name), { recursive: true, force: true });
  }
}

/** Streams a request body to a file and tells its SHA-256. */
async function receive(request, path) {
  const hash = createHash('sha256');
  let size = 0;
  await pipeline(
    request,
    new Transform({
      transform(chunk, _encoding, done) {
        size += chunk.length;
        hash.update(chunk);
        done(size > MAX_BYTES ? new Error('too large') : null, chunk);
      },
    }),
    createWriteStream(path),
  );
  return hash.digest('hex');
}

const json = async (request) => {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  return JSON.parse(Buffer.concat(chunks).toString() || '{}');
};

async function route(request, response) {
  const send = (status, body) => response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
  const path = new URL(request.url, 'http://renderer').pathname;
  if (path === '/health') return send(200, { ok: true });
  // A page cannot set this header without a preflight, which is never answered: the rendered
  // project cannot talk to this server even if it found a way to it.
  if (request.headers['x-remppeg'] !== 'render') return send(403, { error: 'forbidden' });
  const [, kind, id, part, name] = path.split('/');

  if (kind === 'projects' && /^[0-9a-f]{64}$/.test(id ?? '')) {
    if (request.method === 'GET') {
      const info = await ready(id);
      return info ? send(200, info) : send(404, { error: 'unknown' });
    }
    if (request.method === 'PUT') {
      await mkdir(CACHE, { recursive: true });
      const zip = join(CACHE, `${randomUUID()}.zip`);
      try {
        if ((await receive(request, zip)) !== id) return send(400, { error: 'checksum' });
        return send(200, await inTurn(async () => (await ready(id)) ?? prepare(id, zip, listCompositions)));
      } catch (error) {
        if (!(error instanceof ProjectError)) throw error;
        return send(422, { error: error.message });
      } finally {
        await rm(zip, { force: true });
      }
    }
  }

  if (kind === 'jobs' && !id && request.method === 'POST') {
    await sweep();
    const job = { id: randomUUID(), state: 'new', progress: 0, files: {}, cancel: () => {} };
    job.dir = join(JOBS, job.id);
    await mkdir(job.dir, { recursive: true });
    jobs.set(job.id, job);
    return send(201, { id: job.id });
  }
  const job = kind === 'jobs' ? jobs.get(id) : undefined;
  if (job) {
    if (part === 'files' && request.method === 'PUT' && /^\w[\w.-]*$/.test(name ?? '')) {
      await receive(request, join(job.dir, name));
      return send(200, {});
    }
    if (part === 'start' && request.method === 'POST') {
      start(job, await json(request));
      return send(202, {});
    }
    if (part === 'outputs' && request.method === 'GET' && job.files[name]) {
      const file = join(job.dir, job.files[name]);
      if (!existsSync(file)) return send(404, { error: 'unknown' });
      response.writeHead(200, { 'content-type': 'application/octet-stream', 'x-file': job.files[name] });
      return void (await pipeline(createReadStream(file), response));
    }
    if (!part && request.method === 'GET') {
      const outputs = job.state === 'done' ? Object.keys(job.files) : [];
      return send(200, { state: job.state, progress: job.progress, error: job.error ?? null, outputs });
    }
    if (!part && request.method === 'DELETE') {
      job.cancel();
      jobs.delete(job.id);
      // After the queue lets go of it, so that nothing writes into a folder that is gone.
      void inTurn(() => rm(job.dir, { recursive: true, force: true }));
      return send(200, {});
    }
  }
  return send(404, { error: 'unknown' });
}

await rm(JOBS, { recursive: true, force: true });
await mkdir(JOBS, { recursive: true });
await startProxy(3301);
const server = createServer((request, response) => {
  route(request, response).catch((error) => {
    console.error(request.method, request.url, error);
    if (response.headersSent) return response.destroy();
    response.writeHead(500, { 'content-type': 'application/json' }).end(JSON.stringify({ error: String(error.message ?? error) }));
  });
});
// A large video may take longer than the default five minutes to arrive.
server.requestTimeout = 0;
server.listen(3300, '0.0.0.0', () => console.log('Renderer is ready'));
