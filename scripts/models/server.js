// A stand-in for fal.ai, Replicate and Gemini. Runs inside the api container, see mock.ts.
// CATALOG and MEDIA are defined above this text. Prints a JSON line about every request that matters.
const requests = new Map();
const uploads = new Map();
const limited = new Set();
const say = (event) => console.log(JSON.stringify(event));
const json = (body, status = 200, headers = {}) => Response.json(body, { status, headers });
const link = (name) => `https://files.mock/${name}`;

/** What each model answers, in the shape its real schema promises. */
const RESULTS = {
  'fal-ai/kling-video/v2.5-turbo/pro/image-to-video': () => ({ video: { url: link('clip.mp4'), content_type: 'video/mp4' } }),
  'fal-ai/nano-banana/edit': () => ({ images: [{ url: link('one.png') }, { url: link('two.png') }], description: 'two pictures' }),
  'bytedance/seedance-2.6/text-to-video': () => ({ video: { url: link('clip.mp4') }, seed: 7 }),
  'fal-ai/moondream3-preview/detect': () => ({ objects: [{ x_min: 0.1, y_min: 0.2, x_max: 0.3, y_max: 0.4 }], finish_reason: 'stop' }),
  'fal-ai/trellis-2': () => ({ model_glb: { url: link('model.glb') } }),
  'fal-ai/minimax/speech-02-hd': () => ({ audio: { url: link('voice.mp3') }, duration_ms: 1000 }),
  'black-forest-labs/flux-schnell': () => [link('one.png')],
  'real-esrgan-version': () => link('one.png'),
  'whisper-version': () => ({ transcription: 'hello there', detected_language: 'english', segments: [{ id: 0, text: 'hello there' }] }),
  'google/nano-banana': () => link('clip.mp4'),
};

/** Words in the prompt choose what goes wrong. */
function step(request) {
  request.polls++;
  if (request.prompt.includes('forever')) return 'running';
  return request.polls < 3 ? 'running' : 'done';
}
function accept(provider, model, input, key) {
  const id = crypto.randomUUID();
  requests.set(id, { model, input, polls: 0, prompt: String(input.prompt ?? input.text ?? '') });
  say({ event: 'submit', provider, model, input, key: key.slice(0, 8), id });
  return id;
}

Bun.serve({
  port: 18090,
  hostname: '0.0.0.0',
  maxRequestBodySize: 256 * 1024 * 1024,
  async fetch(request) {
    const url = new URL(request.url);
    const [, host, ...rest] = url.pathname.split('/');
    const path = rest.join('/');
    const key = (request.headers.get('authorization') ?? request.headers.get('x-goog-api-key') ?? '').replace(/^(Key|Bearer) /, '');
    const { method } = request;

    if (host === 'files.mock') {
      const upload = uploads.get(path);
      if (upload) return new Response(upload.bytes, { headers: { 'content-type': upload.type } });
      const [name] = path.split('/').slice(-1);
      // The first download fails after the model has been paid for.
      if (name === 'flaky.png' && !limited.has(url.pathname)) {
        limited.add(url.pathname);
        say({ event: 'flaky' });
        return new Response('try later', { status: 503 });
      }
      const file = MEDIA[name === 'flaky.png' ? 'one.png' : name];
      if (!file) return new Response('no such file', { status: 404 });
      return new Response(Buffer.from(file, 'base64'), { headers: { 'content-type': 'application/octet-stream' } });
    }
    if (host === 'upload.mock' && method === 'PUT') {
      const bytes = await request.arrayBuffer();
      uploads.set(path, { bytes, type: request.headers.get('content-type') });
      say({ event: 'upload', provider: 'fal', size: bytes.byteLength, type: request.headers.get('content-type'), leaked: key !== '' });
      return new Response('');
    }

    if (host === 'api.fal.ai') {
      const wanted = url.searchParams.get('endpoint_id');
      const query = (url.searchParams.get('q') ?? '').toLowerCase();
      const expand = url.searchParams.has('expand');
      const found = CATALOG.fal.filter((entry) => (wanted ? entry.endpoint_id === wanted : entry.endpoint_id.includes(query)));
      return json({ models: found.map(({ openapi, ...entry }) => (expand ? { ...entry, openapi } : entry)), has_more: false });
    }
    if (host === 'rest.fal.ai') {
      const { file_name, content_type } = await request.json();
      const name = `${crypto.randomUUID()}/${file_name}`;
      say({ event: 'initiate', type: content_type });
      return json({ upload_url: `https://upload.mock/${name}`, file_url: link(name) });
    }
    if (host === 'queue.fal.run') {
      const known = /^(.+)\/requests\/([\w-]+)(\/status|\/cancel)?$/.exec(path);
      if (!known) {
        // Accepts checks, refuses work: exactly what a key without money does.
        if (key.startsWith('fal-poor')) {
          say({ event: 'refused', provider: 'fal' });
          return json({ detail: 'User is locked. Reason: Exhausted balance.' }, 403);
        }
        const input = await request.json();
        if (String(input.prompt).includes('outage')) {
          say({ event: 'outage' });
          return new Response('bad gateway', { status: 502 });
        }
        const id = accept('fal', path, input, key);
        const base = `https://queue.fal.run/${path.split('/').slice(0, 2).join('/')}/requests/${id}`;
        return json({ request_id: id, response_url: base, status_url: `${base}/status`, cancel_url: `${base}/cancel`, status: 'IN_QUEUE' });
      }
      const [, , id, action] = known;
      const entry = requests.get(id);
      if (!entry) return json({ detail: 'not found' }, 404);
      if (action === '/cancel') {
        say({ event: 'cancel', provider: 'fal', id });
        return json({ status: 'CANCELLATION_REQUESTED' }, 202);
      }
      if (action === '/status') {
        return step(entry) === 'done'
          ? json({ status: 'COMPLETED', logs: [] })
          : json({ status: 'IN_PROGRESS', logs: [{ message: ` ${entry.polls * 20}%|##   |` }] }, 202);
      }
      if (entry.prompt.includes('forbidden')) {
        return json({ detail: [{ loc: ['body', 'prompt'], msg: 'The prompt was flagged by the content checker', type: 'content_policy_violation' }] }, 422);
      }
      const result = RESULTS[entry.model]();
      if (entry.prompt.includes('flaky')) result.images = [{ url: link('flaky.png') }];
      return json(result);
    }

    if (host === 'api.replicate.com') {
      if (key === '') return json({ title: 'Unauthenticated', detail: 'You did not pass an authentication token' }, 401);
      const listed = CATALOG.replicate.map(({ latest_version, ...model }) => model);
      if (path === 'v1/account') return json({ type: 'user', username: 'mock' });
      if (path === 'v1/collections/official') return json({ models: listed.filter((model) => model.is_official) });
      if (path === 'v1/search') {
        const query = url.searchParams.get('query').toLowerCase();
        return json({ models: listed.filter(({ owner, name }) => `${owner}/${name}`.includes(query)).map((model) => ({ model, metadata: { tags: ['mock'] } })) });
      }
      if (path === 'v1/files') {
        const file = (await request.formData()).get('content');
        const name = `${crypto.randomUUID()}/${file.name}`;
        uploads.set(name, { bytes: await file.arrayBuffer(), type: file.type });
        say({ event: 'upload', provider: 'replicate', size: file.size, type: file.type });
        return json({ id: name, urls: { get: link(name) } }, 201);
      }
      const create = /^v1\/(?:models\/(.+)\/)?predictions$/.exec(path);
      if (create && method === 'POST') {
        if (!limited.has(key)) {
          limited.add(key);
          say({ event: 'limited' });
          return json({ detail: 'Request was throttled.', status: 429, retry_after: 2 }, 429, { 'retry-after': '2' });
        }
        const { version, input } = await request.json();
        return json({ id: accept('replicate', create[1] ?? version, input, key), status: 'starting' }, 201);
      }
      const known = /^v1\/predictions\/([\w-]+)(\/cancel)?$/.exec(path);
      if (known) {
        const entry = requests.get(known[1]);
        if (known[2]) {
          say({ event: 'cancel', provider: 'replicate', id: known[1] });
          return json({ status: 'canceled' });
        }
        if (step(entry) !== 'done') return json({ status: 'processing', output: null, logs: ` ${entry.polls * 30}%|###  |` });
        if (entry.prompt.includes('forbidden')) return json({ status: 'failed', error: 'CUDA out of memory', output: null });
        return json({ status: 'succeeded', output: RESULTS[entry.model]() });
      }
      const model = /^v1\/models\/([^/]+)\/([^/]+)$/.exec(path);
      const found = model && CATALOG.replicate.find(({ owner, name }) => owner === model[1] && name === model[2]);
      return found ? json(found) : json({ detail: 'The requested resource could not be found.' }, 404);
    }

    if (host === 'generativelanguage.googleapis.com') {
      if (path === 'v1beta/models') return json({ models: [] });
      const { model, input, response_format } = await request.json();
      say({
        event: 'submit', provider: 'gemini', model, format: response_format,
        input: input.map((part) => (part.type === 'image' ? { type: 'image', mime: part.mime_type, size: part.data.length } : part)),
      });
      const text = { type: 'text', text: 'Here it is' };
      if (input[0].text.includes('forbidden')) return json({ steps: [{ type: 'model_output', content: [{ type: 'text', text: 'I cannot draw that' }] }] });
      return json({ steps: [{ type: 'thought' }, { type: 'model_output', content: [text, { type: 'image', mime_type: 'image/png', data: MEDIA['one.png'] }] }] });
    }
    // Other services: the key is fine.
    return json({});
  },
});
say({ event: 'ready' });
