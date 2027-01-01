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

/** Topics are dealt out to the lines in turn, so that each one has to be gathered from several places. */
function sorted(instructions, text) {
  const asked = /exactly (\d+) topics/.exec(instructions ?? '');
  if (!asked) return null;
  const count = Number(asked[1]);
  const lines = String(text).split('\n');
  return JSON.stringify({
    titles: Array.from({ length: count }, (_, i) => `found ${i + 1}`),
    ranges: lines.map((_, i) => [i + 1, i + 1, (i % count) + 1]),
  });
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
      say({ event: 'upload', provider: path.startsWith('remppeg/') ? 'apipass' : 'fal', size: bytes.byteLength, type: request.headers.get('content-type'), leaked: key !== '' });
      return new Response('');
    }

    // Their storage: a signed address first, the public one follows from the name.
    if (host === 'apipass.dev' && path === 'api/presigned-url') {
      const { fileName } = await request.json();
      return json({ status: 200, data: `https://upload.mock/${fileName}` });
    }
    if (host === 'api.apipass.dev') {
      if (path === 'v1/models') {
        const models = CATALOG.apipass.map(({ name, display_name, brand, task_type, description }) => ({
          slug: name, brand, display_name, description, thumbnail_url: null,
          endpoints: [{ name, display_name, task_type, task_type_name: task_type }],
        }));
        return json({ total: models.length, models });
      }
      if (path.startsWith('v1/models/types/')) {
        const found = CATALOG.apipass.find(({ name }) => name === decodeURIComponent(path.slice('v1/models/types/'.length)));
        return found ? json(found) : json({ detail: 'Model type not found' }, 404);
      }
      if (!key || key.startsWith('api-bad')) return json({ detail: 'Invalid API key.' }, 401);
      if (path === 'api/v1/jobs/createTask') {
        // A refusal inside a successful answer.
        if (key.startsWith('api-poor')) {
          say({ event: 'refused', provider: 'apipass' });
          return json({ code: 402, msg: 'Insufficient credits' });
        }
        const { model, channel, input } = await request.json();
        return json({ code: 200, message: 'success', data: { taskId: accept('apipass', model, { ...input, channel }, key) } });
      }
      if (path === 'api/v1/jobs/recordInfo') {
        const entry = requests.get(url.searchParams.get('taskId'));
        if (!entry) return json({ detail: 'Task not found' }, 404);
        if (step(entry) !== 'done') return json({ code: 200, data: { state: 'generating' } });
        if (entry.prompt.includes('forbidden')) return json({ code: 501, data: { state: 'fail', failCode: '500', failMsg: 'Rejected by the content policy' } });
        const result = {
          'mock/painter': { resultUrls: [link('one.png')] },
          'mock-video': { resultUrls: [link('clip.mp4'), link('two.png')] },
          'suno/generate': { data: [{ id: 'song-1', audio_url: link('voice.mp3'), image_url: link('one.png') }, { id: 'song-2', audio_url: link('voice.mp3'), image_url: link('one.png') }] },
          'mock/transcribe': { resultObject: { text: 'words from ApiPass' } },
        }[entry.model];
        return json({ code: 200, data: { state: 'success', resultJson: JSON.stringify(result) } });
      }
      if (path === 'v1/chat/completions') {
        if (key.startsWith('api-poor')) {
          say({ event: 'refused', provider: 'apipass' });
          return json({ detail: 'Insufficient credits' }, 402);
        }
        const { model, ...body } = await request.json();
        say({ event: 'submit', provider: 'apipass', model, input: body, key: key.slice(0, 8) });
        const topics = sorted(body.messages[0].content, body.messages.at(-1).content);
        return json({ choices: [{ message: { role: 'assistant', content: topics ?? 'ApiPass says hello' } }] });
      }
    }

    if (host === 'tooken.club') {
      if (path === 'api/club/catalog') return json({ success: true, data: { models: CATALOG.tooken } });
      if (!key || key.startsWith('tk-bad')) return json({ error: { code: 'invalid_api_key', message: 'Invalid token' } }, 401);
      if (path === 'v1/models') return json({ data: [] });
      const poor = () => {
        say({ event: 'refused', provider: 'tooken' });
        return json({ error: { code: 'insufficient_user_quota', message: 'Not enough balance' } }, 403);
      };
      if (path === 'v1/videos' && method === 'POST') {
        if (key.startsWith('tk-poor')) return poor();
        const input = request.headers.get('content-type').includes('json')
          ? await request.json()
          : Object.fromEntries([...(await request.formData())].map(([name, value]) => [name, typeof value === 'string' ? value : { type: value.type, size: value.size }]));
        const id = accept('tooken', input.model, input, key);
        requests.get(id).key = key;
        return json({ id, status: 'queued' });
      }
      const known = /^v1\/videos\/([\w-]+)(\/content)?$/.exec(path);
      if (known) {
        const entry = requests.get(known[1]);
        // A task is shown only to the key that made it.
        if (!entry || entry.key !== key) return json({ error: { message: 'task not found' } }, 404);
        if (known[2]) return new Response(Buffer.from(MEDIA['clip.mp4'], 'base64'), { headers: { 'content-type': 'video/mp4' } });
        if (step(entry) !== 'done') return json({ id: known[1], status: 'in_progress', progress: entry.polls * 20 });
        return entry.prompt.includes('forbidden')
          ? json({ id: known[1], status: 'failed', error: { message: 'Rejected by the content policy' } })
          : json({ id: known[1], status: 'completed' });
      }
      if (path === 'v1/chat/completions') {
        if (key.startsWith('tk-poor')) return poor();
        const { model, ...body } = await request.json();
        say({ event: 'submit', provider: 'tooken', model, input: body, key: key.slice(0, 8) });
        const topics = sorted(body.messages[0].content, body.messages.at(-1).content);
        return json({ choices: [{ message: { role: 'assistant', content: topics ?? 'Tooken says hello' } }] });
      }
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
      if (entry.model === 'openrouter/router') return json({ output: sorted(entry.input.system_prompt, entry.input.prompt) });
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
        // Replicate has no system prompt of its own here: the instructions lead the prompt.
        const [asked, text] = entry.prompt.split('\n\nThe text:\n');
        const topics = text === undefined ? null : sorted(asked, text);
        return json({ status: 'succeeded', output: topics ? topics.match(/.{1,7}/gs) : RESULTS[entry.model]() });
      }
      const model = /^v1\/models\/([^/]+)\/([^/]+)$/.exec(path);
      const found = model && CATALOG.replicate.find(({ owner, name }) => owner === model[1] && name === model[2]);
      return found ? json(found) : json({ detail: 'The requested resource could not be found.' }, 404);
    }

    if (host === 'huggingface.co' && path.startsWith('api/models')) {
      // The real one lists providers as an array in a search and as an object for one model.
      const id = path.slice('api/models/'.length);
      if (!id) {
        const query = (url.searchParams.get('search') ?? '').toLowerCase();
        return json(CATALOG.hub.filter((model) => model.id.toLowerCase().includes(query)));
      }
      const found = CATALOG.hub.find((model) => model.id === id);
      if (!found) return json({ error: 'Invalid username or password.' }, 401);
      const mapping = Object.fromEntries(found.inferenceProviderMapping.map(({ provider, ...rest }) => [provider, rest]));
      return json({ ...found, inferenceProviderMapping: mapping });
    }
    if (host === 'router.huggingface.co') {
      const [route, ...more] = rest.slice(0);
      const inner = more.join('/');
      const said = (input, model) => say({ event: 'submit', provider: 'hf', route, model, input, key: key.slice(0, 8) });
      const queued = (model, prompt) => {
        const id = crypto.randomUUID();
        requests.set(id, { model, polls: 0, prompt });
        return id;
      };
      const short = (value) => (typeof value === 'string' && value.length > 80 ? value.slice(0, 80) : value);
      const shorten = (input) => Object.fromEntries(Object.entries(input).map(([name, value]) => [name, Array.isArray(value) ? value.map(short) : short(value)]));

      if (route === 'v1') {
        const { model, messages, ...settings } = await request.json();
        said({ ...settings, messages: messages.map(({ role, content }) => ({ role, content: Array.isArray(content) ? content.map((part) => (part.image_url ? { type: part.type, url: short(part.image_url.url) } : part)) : content })) }, model);
        const topics = sorted(messages[0].content, messages.at(-1).content);
        return json({ choices: [{ message: { role: 'assistant', content: topics ?? 'I see a test card' } }] });
      }
      if (route === 'fal-ai') {
        const known = /^(.+)\/requests\/([\w-]+)(\/status)?$/.exec(inner);
        if (known) {
          const entry = requests.get(known[2]);
          if (url.searchParams.get('_subdomain') !== 'queue') return json({ detail: 'not the queue' }, 404);
          if (!known[3]) return json({ images: [{ url: link('one.png') }] });
          return step(entry) === 'done' ? json({ status: 'COMPLETED', logs: [] }) : json({ status: 'IN_PROGRESS', logs: [] }, 202);
        }
        const input = await request.json();
        said(shorten(input), inner);
        if (url.searchParams.get('_subdomain') !== 'queue') return json({ audio: { url: link('voice.mp3') } });
        const app = inner.split('/').slice(0, 2).join('/');
        const id = queued(inner, String(input.prompt));
        return json({ request_id: id, status: 'IN_QUEUE', response_url: `https://queue.fal.run/${app}/requests/${id}` });
      }
      if (route === 'wavespeed') {
        const known = /^api\/v3\/predictions\/([\w-]+)\/result$/.exec(inner);
        if (known) {
          const entry = requests.get(known[1]);
          return json({ data: step(entry) === 'done' ? { status: 'completed', outputs: [link('clip.mp4')] } : { status: 'processing', outputs: [] } });
        }
        const input = await request.json();
        said(shorten(input), inner.replace('api/v3/', ''));
        const id = queued(inner, String(input.prompt));
        return json({ data: { id, urls: { get: `https://api.wavespeed.ai/api/v3/predictions/${id}/result` } } });
      }
      if (route === 'replicate') {
        const known = /^v1\/predictions\/([\w-]+)$/.exec(inner);
        if (known && request.method === 'GET') {
          return json(step(requests.get(known[1])) === 'done' ? { status: 'succeeded', output: link('voice.mp3') } : { status: 'processing' });
        }
        const body = await request.json();
        said({ ...body.input, version: body.version, prefer: request.headers.get('prefer') }, inner);
        // Slower than the request is held open for.
        if (String(body.input.text).includes('slow')) return json({ id: queued(inner, ''), status: 'processing' }, 201);
        return json({ id: crypto.randomUUID(), status: 'succeeded', output: link('voice.mp3') }, 201);
      }
      if (route === 'hf-inference') {
        const model = inner.replace('models/', '');
        const type = request.headers.get('content-type');
        if (!type.includes('json')) {
          said({ type, size: (await request.arrayBuffer()).byteLength }, model);
          return json({ text: 'spoken words', chunks: [{ text: 'spoken words', timestamp: [0, 1] }] });
        }
        const input = await request.json();
        said(input, model);
        if (model.includes('Translator')) return json([{ translation_text: 'bonjour' }]);
        return new Response(Buffer.from(MEDIA['two.png'], 'base64'), { headers: { 'content-type': 'image/png' } });
      }
    }

    if (host === 'api.fish.audio') {
      if (!key || key.startsWith('fish-bad')) return json({ status: 401, message: 'Invalid token' }, 401);
      if (path === 'apikey/self') return json({ masked_key: 'fish-***' });
      const model = request.headers.get('model');
      if (path === 'v1/asr') {
        const form = await request.formData();
        const audio = form.get('audio');
        say({ event: 'submit', provider: 'fishaudio', model, type: audio.type, size: audio.size, input: Object.fromEntries([...form].filter(([name]) => name !== 'audio')) });
        return json({ text: 'words from Fish Audio', duration: 1 });
      }
      if (path === 'v1/tts') {
        if (key.startsWith('fish-poor') && model !== 's3-pro-free') {
          say({ event: 'refused', provider: 'fishaudio' });
          return json({ status: 402, message: 'API credit balance is insufficient' }, 402);
        }
        const type = request.headers.get('content-type');
        const body = Buffer.from(await request.arrayBuffer());
        // MessagePack keeps strings and bytes as they are, so both can be found without unpacking.
        const input = type === 'application/json' ? JSON.parse(body) : { flac: body.includes('fLaC'), words: body.includes('words from Fish Audio') };
        say({ event: 'submit', provider: 'fishaudio', model, type, key: key.slice(0, 9), size: body.length, input });
        return new Response(Buffer.from(MEDIA['voice.mp3'], 'base64'), { headers: { 'content-type': 'audio/mpeg' } });
      }
    }

    if (host === 'generativelanguage.googleapis.com') {
      if (path === 'v1beta/models') return json({ models: [] });
      const { model, input, response_format, system_instruction } = await request.json();
      // With instructions it is a translation or a split, without them a picture, unless sound was asked for.
      if (response_format?.type === 'audio') {
        say({ event: 'submit', provider: 'gemini', model, input: { text: input[0].content[0].text } });
        return json({ steps: [{ type: 'model_output', content: [{ type: 'audio', mime_type: 'audio/mpeg', data: MEDIA['voice.mp3'] }] }] });
      }
      const topics = sorted(system_instruction, input[0]?.text);
      if (topics) {
        say({ event: 'submit', provider: 'gemini', model, input: { system_instruction, text: input[0].text } });
        return json({ steps: [{ type: 'model_output', content: [{ type: 'text', text: topics }] }] });
      }
      // Asked to read the words on frames, it sees one title on the first of them.
      if (/overlay text/.test(system_instruction ?? '')) {
        say({ event: 'submit', provider: 'gemini', model, input: { system_instruction, text: input[0].text } });
        return json({ steps: [{ type: 'model_output', content: [{ type: 'text', text: JSON.stringify({ frames: [{ n: 1, text: 'HOOK', place: 'top' }] }) }] }] });
      }
      // Asked for the moments that matter, the last sentence is the one.
      if (/Pick at most \d+ moments/.test(system_instruction ?? '')) {
        say({ event: 'submit', provider: 'gemini', model, input: { system_instruction, text: input[0].text } });
        const moments = [input[0].text.split('\n').length];
        return json({ steps: [{ type: 'model_output', content: [{ type: 'text', text: JSON.stringify({ moments }) }] }] });
      }
      // A split is answered with parts of equal numbers of sentences.
      const split = /into exactly (\d+) consecutive parts/.exec(system_instruction ?? '');
      if (split) {
        const count = Number(split[1]);
        const total = input[0].text.split('\n').length;
        const parts = Array.from({ length: count }, (_, i) => ({ last: Math.round((total * (i + 1)) / count), title: `part ${i + 1}` }));
        say({ event: 'submit', provider: 'gemini', model, input: { system_instruction, text: input[0].text } });
        return json({ steps: [{ type: 'model_output', content: [{ type: 'text', text: JSON.stringify({ parts }) }] }] });
      }
      if (system_instruction) {
        say({ event: 'submit', provider: 'gemini', model, input: { system_instruction, text: input[0].text } });
        return json({ steps: [{ type: 'thought' }, { type: 'model_output', content: [{ type: 'text', text: `translated: ${input[0].text}` }] }] });
      }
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
