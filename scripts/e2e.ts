/**
 * End-to-end check against a running stack: `docker compose up -d --build --wait && bun run e2e`.
 * Goes through the gateway only, exactly like a browser. Scenarios are independent and
 * run at the same time, each in a project of its own that is deleted afterwards.
 */
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { join, resolve } from 'node:path';
import { strToU8, zipSync } from 'fflate';
import { readPack, writePack } from '../packages/infra/src/sound-pack.ts';
import { graphRevision, targetPorts, type Graph } from '../packages/node-sdk/src/index.ts';
import { CLIPS, defineModel, formatGraph, recipeSchema, registry, SOUNDS, type ModelManifest } from '../packages/nodes/src/index.ts';
import type {
  AssetDTO, CatalogModelDTO, CharacterDTO, CleanupResultDTO, JobDTO, MediaItemDTO, StorageDTO, KeyAccountDTO, LicenseDTO, NodeStates, OutputsDTO, ProjectDTO, ProjectEvent, ProjectSummaryDTO, ProjectUploadDTO, ReviewDTO, RunResultDTO,
  SystemDTO,
} from '../packages/protocol/src/index.ts';
import { fixture, mark } from './fixture.ts';
import { startMock, type Mock } from './models/mock.ts';

const WEB = process.env.WEB_URL ?? 'http://localhost:8090';
/** Generous: a CI runner has a third of the cores of a workstation. */
const TIMEOUT = 300_000;
/** File links come without a host. */
const file = (url: string) => new URL(url, WEB);

let failures = 0;
function check(name: string, ok: unknown, detail?: unknown): void {
  if (!ok) failures++;
  console.log(`${ok ? '  ok  ' : ' FAIL '} ${name}${ok || detail === undefined ? '' : ` → ${JSON.stringify(detail)}`}`);
}

async function http<T>(method: string, path: string, body?: unknown, expected?: number): Promise<T> {
  const response = await fetch(`${WEB}/api${path}`, {
    method,
    ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }),
  });
  const text = await response.text();
  if (expected ? response.status !== expected : !response.ok) {
    throw new Error(`${method} ${path} → ${response.status} ${text}`);
  }
  return (text ? JSON.parse(text) : undefined) as T;
}

/** Files of the editor on a second disk: a folder made for the test inside the folder of disks. */
async function disks(p: Project) {
  const root = async (script: string) => {
    const run = Bun.spawn(['docker', 'compose', 'exec', '-T', '-u', 'root', 'api', 'sh', '-c', script], { stdout: 'pipe', stderr: 'pipe' });
    if (await run.exited) throw new Error(await new Response(run.stderr).text());
  };
  const storageNow = () => http<StorageDTO>('GET', '/storage');
  const moved = async () => {
    for (const deadline = Date.now() + TIMEOUT; Date.now() < deadline; await Bun.sleep(500)) {
      const now = await storageNow();
      if (!now.move?.running) return now;
    }
    throw new Error('the move did not finish');
  };
  const mine = async () => (await http<MediaItemDTO[]>('GET', '/media')).filter((item) => item.projectId === p.id);
  const { settings } = await storageNow();
  await root('mkdir -p /disks/e2e && chown 1000:1000 /disks/e2e');
  try {
    const offered = (await storageNow()).disks.find((disk) => disk.name === 'e2e');
    check('disks: a folder of the server is offered', offered && !offered.connected, offered);
    await http('POST', '/storage/disks/e2e/connect');
    await http('POST', '/storage/primary', { disk: 'e2e' });

    const clip = await p.upload(await fixture('disk.mp4', `-f lavfi -i "testsrc2=s=320x240:r=25:d=2,${mark}" -c:v libx264 -preset veryfast -pix_fmt yuv420p`));
    await p.save(build(['src', 'source.video', { asset: clip.id }], ['cut', 'video.trim', { start: 0, end: 1 }, { 'in:video': 'src.video' }]));
    const { state } = await p.run();
    const result = media(state.cut?.outputs)!;
    const items = await mine();
    const upload = items.find((item) => item.source === 'upload');
    const render = items.find((item) => item.source === 'render');
    check('disks: the upload and the render go to the chosen disk', upload?.disk === 'e2e' && render?.disk === 'e2e' && upload.used && render.used, items);

    const url = file(result.url!);
    const signature = url.searchParams.get('X-Amz-Signature')!;
    const [whole, part, forged, asked, inside, download] = await Promise.all([
      fetch(url),
      fetch(url, { headers: { range: 'bytes=0-99' } }),
      fetch(url.href.replace(signature, [...signature].reverse().join(''))),
      fetch(`${WEB}/api/storage/file`, { headers: { 'x-file-uri': url.pathname } }),
      fetch(`${WEB}/_disks/e2e/files/${url.pathname.replace(/^\/[^/]+\//, '')}`),
      fetch(file(render!.downloadUrl!)),
    ]);
    const sizes = [(await whole.arrayBuffer()).byteLength, (await part.arrayBuffer()).byteLength];
    check('disks: the gateway sends a file of the disk by its signed link, in parts too', whole.status === 200 && whole.headers.get('content-type') === 'video/mp4' && sizes[0] === result.info.size && part.status === 206 && sizes[1] === 100, [whole.status, part.status, sizes]);
    check('disks: and not without the signature', forged.status === 403 && asked.status === 404 && inside.status === 404, [forged.status, asked.status, inside.status]);
    check('disks: a download keeps its name', download.status === 200 && download.headers.get('content-disposition')?.startsWith('attachment'), [download.status, download.headers.get('content-disposition')]);

    await http('POST', '/storage/primary', { disk: null });
    await http('POST', '/storage/move', { disk: null });
    const after = await moved();
    const back = await mine();
    check('disks: files move back and the same links work', !after.move?.error && back.every((item) => item.disk === null) && (await fetch(url)).status === 200, [after.move, back]);

    const count = (keepUsed: boolean) => http<CleanupResultDTO>('POST', '/storage/cleanup', { renders: true, uploads: false, olderThanDays: 0, keepUsed, dryRun: true });
    const [kept, all] = [await count(true), await count(false)];
    check('cleanup: a dry run counts, and keeps what nodes show', all.count > kept.count && all.bytes > kept.bytes && (await mine()).length === 2, [kept, all]);
    const saved = await http<StorageDTO>('PUT', '/storage/settings', { auto: false, days: 9, minFreeGb: 1 });
    check('cleanup: the settings are kept', saved.settings.days === 9 && (await storageNow()).settings.minFreeGb === 1, saved.settings);

    const gone = await http<CleanupResultDTO>('POST', '/media/delete', { ids: [render!.id] });
    const nodes = await p.state();
    check('library: a deleted render is gone, and its node is to be rendered again', gone.count === 1 && (await fetch(url)).status === 404 && !media(nodes.cut?.outputs), [gone, nodes.cut]);
    await http('POST', '/media/delete', { ids: [upload!.id] });
    check('library: a deleted upload leaves the project', (await mine()).length === 0 && (await http<AssetDTO[]>('GET', `/projects/${p.id}/assets`)).length === 0);

    await http('DELETE', '/storage/disks/e2e');
    check('disks: an empty disk is let go', (await storageNow()).disks.find((disk) => disk.name === 'e2e')?.connected === false);
  } finally {
    await http('POST', '/storage/primary', { disk: null }).catch(() => {});
    await http('PUT', '/storage/settings', settings).catch(() => {});
    // Whatever a failed run left on the test disk goes back before the folder does.
    await http('POST', '/storage/move', { disk: null }).catch(() => {});
    await moved().catch(() => {});
    await http('DELETE', '/storage/disks/e2e').catch(() => {});
    await root('rm -rf /disks/e2e').catch(() => {});
  }
}

/** The editor as an agent sees it, through the official client of the protocol. */
async function agent(p: Project, clip: File) {
  const client = new Client({ name: 'e2e', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL('/api/mcp', WEB)));
  const tool = async <T = any>(name: string, args: Record<string, unknown> = {}, refused = false): Promise<T> => {
    const result = await client.callTool({ name, arguments: args });
    const text = (result.content as { text: string }[])[0]!.text;
    if (Boolean(result.isError) !== refused) throw new Error(`${name} → ${text}`);
    // A refusal of the protocol itself, such as of bad arguments, is not JSON.
    return (text.startsWith('{') || text.startsWith('[') ? JSON.parse(text) : text) as T;
  };
  let component: string | undefined;
  let folder: string | undefined;
  try {
    const { tools } = await client.listTools();
    check('mcp: the tools are listed', ['edit_project', 'extract_component', 'run_project'].every((name) => tools.some((t) => t.name === name)), tools.map((t) => t.name));
    const [types, described] = [await tool<string[]>('list_node_types', { query: 'video.trim' }), await tool<any[]>('describe_node', { types: ['video.trim'] })];
    check('mcp: node types are found and described', types.length === 1 && described[0].params.some((param: any) => param.name === 'start'), [types, described]);

    const { file: id, uploadUrl } = await tool('upload_file', { project: p.id, name: clip.name, size: clip.size });
    const put = await fetch(uploadUrl, { method: 'PUT', body: clip });
    const ready = await tool('finish_upload', { file: id });
    check('mcp: a file is uploaded by the link it gives', put.ok && ready.status === 'ready' && ready.kind === 'video', [put.status, ready]);

    const seen = p.events.length;
    const made = await tool('edit_project', {
      project: p.id,
      operations: [
        { op: 'add_node', id: 'src', type: 'source.video', params: { asset: id } },
        { op: 'add_node', id: 'cut', type: 'video.trim', params: { start: 0, end: 2 } },
        { op: 'add_node', id: 'fade', type: 'video.fade' },
        { op: 'connect', from: 'src', to: 'cut.video' },
        { op: 'connect', from: 'cut', to: 'fade.video' },
      ],
    });
    check('mcp: an edit builds a graph without issues', made.nodes.length === 3 && made.nodes.every((node: any) => !node.issues), made);
    await p.until('the graph event', () => p.events.slice(seen).some((e) => e.type === 'graph'));
    check('mcp: the editor is told about it', true);

    const refusal = await tool('edit_project', { project: p.id, operations: [{ op: 'remove_node', node: 'src' }, { op: 'set_params', node: 'cut', params: { nope: 1 } }] }, true);
    const after = await http<ProjectDTO>('GET', `/projects/${p.id}`);
    check('mcp: a refused edit changes nothing', refusal.error.includes('nope') && after.graph.nodes.length === 3, refusal);

    const stale = await fetch(`${WEB}/api/projects/${p.id}/graph`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ graph: build(), viewport: null, base: graphRevision(build()) }),
    });
    check('mcp: a save made over an older graph is refused', stale.status === 409, stale.status);

    const one = await tool('run_project', { project: p.id, targets: ['cut'], waitSeconds: 240 });
    const link = one.nodes.find((node: any) => node.id === 'cut')?.results?.video?.url;
    const got = link ? await fetch(link) : null;
    const bytes = got?.ok ? (await got.arrayBuffer()).byteLength : 0;
    check('mcp: one block is rendered and its file downloaded', one.status === 'completed' && bytes > 1000, [one.status, got?.status, bytes, link]);

    folder = (await tool('create_super_project', { name: 'e2e super project', projects: [p.id] })).id as string;
    const extracted = await tool('extract_component', { project: p.id, nodes: ['cut', 'fade'], name: 'e2e component', callId: 'call' });
    component = extracted.component.id;
    const grouped = (await tool<any[]>('list_super_projects')).find((item) => item.id === folder);
    check('mcp: a component joins the super project of its parent', [p.id, component].every((id) => grouped?.projects.some((item: any) => item.id === id)), grouped);
    check('mcp: a part becomes a component', extracted.project.nodes.length === 2 && extracted.component.inputs.length === 1 && extracted.component.outputs.length === 1, extracted);
    const run = await tool('run_project', { project: p.id, waitSeconds: 240 });
    const call = run.nodes.find((node: any) => node.id === 'call');
    check('mcp: and the project renders through it', run.status === 'completed' && near(call?.results?.video?.info?.duration, 2), run);

    await tool('set_project_role', { project: p.id, role: 'entry' });
    await tool('set_project_role', { project: component, role: 'final' });
    const roles = (await tool<any[]>('list_super_projects')).find((item) => item.id === folder)?.projects;
    const role = (of: string) => roles?.find((item: any) => item.id === of)?.role;
    check('mcp: a project is marked as an entry or a final point', role(p.id) === 'entry' && role(component!) === 'final', roles);

    const going = await tool('run_project', { project: p.id, targets: ['call'], force: true, waitSeconds: 0 });
    const renders = await tool<any[]>('list_renders');
    check('mcp: what renders now is listed', going.status !== 'running' || renders.some((r) => r.project.id === p.id && r.total >= 1), [going.status, renders]);
    await tool('run_project', { project: p.id, waitSeconds: 240 });

    const [sent] = await tool<any[]>('request_review', { project: p.id, node: 'call', note: 'look' });
    const twice = await tool<any[]>('request_review', { project: p.id, node: 'call' });
    const shown = await fetch(sent.url);
    check('mcp: a rendered result is handed over to be judged',
      sent.status === 'pending' && sent.draft === false && shown.ok && twice.length === 1 && twice[0].id === sent.id && twice[0].note === 'look', [sent, twice, shown.status]);
    const kept_ = (await http<ReviewDTO[]>('GET', '/reviews')).find((item) => item.id === sent.id);
    check('mcp: it is a copy that the cache does not own', kept_ && 's3Key' in kept_.artifact && kept_.artifact.s3Key.startsWith(`reviews/${p.id}/`), kept_);
    await http('PATCH', `/reviews/${sent.id}`, { status: 'rejected', comment: 'again, please' });
    const [verdict] = await tool<any[]>('list_reviews', { project: p.id, status: 'rejected' });
    check('mcp: the verdict reaches the agent', verdict?.id === sent.id && verdict.comment === 'again, please', verdict);
    await tool('withdraw_review', { review: sent.id }, true);
    await http('PATCH', `/reviews/${sent.id}`, { status: 'pending' });
    await tool('withdraw_review', { review: sent.id });
    const gone = await fetch(file(shown.url));
    check('mcp: only a waiting material is withdrawn, with its file', (await tool<any[]>('list_reviews', { project: p.id })).length === 0 && gone.status === 404, gone.status);

    await tool('move_projects', { projects: [component], superProject: null });
    await http('PUT', `/projects/${component}/super`, { superProjectId: folder });
    const inside = await http<ProjectDTO>('GET', `/projects/${component}`);
    const missing = await tool('move_projects', { projects: [p.id, crypto.randomUUID()], superProject: null }, true);
    const kept = await http<ProjectDTO>('GET', `/projects/${p.id}`);
    check('mcp: projects move all together or not at all', inside.superProjectId === folder && kept.superProjectId === folder, [missing, inside.superProjectId, kept.superProjectId]);
    await tool('delete_super_project', { superProject: folder });
    folder = undefined;
    const freed = await http<ProjectDTO>('GET', `/projects/${p.id}`);
    check('mcp: a deleted super project leaves its projects', freed.superProjectId === null, freed.superProjectId);

    const drafted = await tool('render_draft', { project: p.id, waitSeconds: 240 });
    check('mcp: a draft render is a tool of its own', tools.some((t) => t.name === 'render_draft') && drafted.status === 'completed', drafted);

    const guarded = await tool('delete_project', { project: component }, true);
    check('mcp: a component in use is not deleted by accident', guarded.error.includes(p.id), guarded);
    const foreign = await fetch(`${WEB}/api/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', origin: 'http://elsewhere.example' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    check('mcp: a page of another site is turned away', foreign.status === 403, foreign.status);
  } finally {
    await client.close();
    if (folder) await http('DELETE', `/super-projects/${folder}`);
    if (component) await http('DELETE', `/projects/${component}`);
  }
}

/* ── A project plus everything it has heard over the WebSocket ───────────── */

class Project {
  readonly events: ProjectEvent[] = [];
  private pinging?: ReturnType<typeof setInterval>;
  private constructor(
    readonly id: string,
    private readonly socket: WebSocket,
  ) {}

  static async create(name: string): Promise<Project> {
    const { id } = await http<ProjectDTO>('POST', '/projects', { name }, 201);
    const socket = new WebSocket(`${WEB.replace('http', 'ws')}/ws?project=${id}`);
    await new Promise((resolve, reject) => {
      socket.onopen = resolve;
      socket.onerror = reject;
    });
    const pong = new Promise((resolve) => (socket.onmessage = resolve));
    socket.send('ping');
    await pong;
    const project = new Project(id, socket);
    socket.onmessage = (event) => {
      if (event.data !== 'pong') project.events.push(JSON.parse(String(event.data)) as ProjectEvent);
    };
    // The gateway drops a silent socket, and building a project takes longer than that. The editor pings too.
    project.pinging = setInterval(() => socket.send('ping'), 20_000);
    return project;
  }

  async until<T>(what: string, find: () => T | undefined | false): Promise<T> {
    const deadline = Date.now() + TIMEOUT;
    for (;;) {
      const found = find();
      if (found) return found;
      if (Date.now() > deadline) throw new Error(`Timed out: ${what}`);
      await Bun.sleep(30);
    }
  }

  async upload(source: File): Promise<AssetDTO> {
    const { asset, uploadUrl } = await http<{ asset: AssetDTO; uploadUrl: string }>(
      'POST', `/projects/${this.id}/assets`, { name: source.name, size: source.size }, 201,
    );
    const put = await fetch(file(uploadUrl), { method: 'PUT', body: source });
    if (!put.ok) throw new Error(`Upload failed: ${put.status} ${await put.text()}`);
    await http('POST', `/assets/${asset.id}/complete`);
    return this.until(`asset ${source.name}`, () =>
      this.events.flatMap((e) => (e.type === 'asset' && e.asset.id === asset.id && ['ready', 'error'].includes(e.asset.status) ? [e.asset] : []))[0],
    );
  }

  save = (graph: Graph) => http<NodeStates>('PUT', `/projects/${this.id}/graph`, { graph, viewport: null });
  state = () => http<NodeStates>('GET', `/projects/${this.id}/state`);
  start = (targets: string[] = [], force = false, draft = false) =>
    http<RunResultDTO>('POST', `/projects/${this.id}/runs`, { targets, force, draft });

  async run(targets: string[] = [], force = false, draft = false) {
    const result = await this.start(targets, force, draft);
    const status = result.runId ? await this.finished(result.runId) : 'nothing to do';
    const jobs = result.runId ? this.jobs(result.runId) : [];
    return { ...result, status, jobs, state: await this.state() };
  }
  finished = (runId: string) =>
    this.until(`run ${runId}`, () => this.events.flatMap((e) => (e.type === 'run' && e.runId === runId ? [e.status] : []))[0]);
  /** The last event of every job in a run. */
  jobs(runId: string): JobDTO[] {
    const last = new Map<string, JobDTO>();
    for (const event of this.events) if (event.type === 'job' && event.job.runId === runId) last.set(event.job.id, event.job);
    return [...last.values()];
  }

  async dispose() {
    clearInterval(this.pinging);
    this.socket.close();
    await http('DELETE', `/projects/${this.id}`);
  }
}

/** `n('trim', 'video.trim', { start: 1 }, { 'in:video': 'src.video' })` */
type Spec = [id: string, type: string, params?: Record<string, unknown>, links?: Record<string, string>];
const build = (...specs: Spec[]): Graph => ({
  version: 1,
  nodes: specs.map(([id, type, params = {}], i) => ({ id, type, params, position: { x: i * 320, y: 0 } })),
  edges: specs.flatMap(([target, , , links = {}]) =>
    Object.entries(links).map(([targetHandle, from]) => {
      // Outputs of a list have a dot of their own: `flux.output.1`.
      const dot = from.indexOf('.');
      const [source, output] = [from.slice(0, dot), from.slice(dot + 1)];
      return { id: `${from}→${target}.${targetHandle}`, source, sourceHandle: `out:${output}`, target, targetHandle };
    }),
  ),
});
const media = (outputs: OutputsDTO | null | undefined, name = 'video') => {
  const artifact = outputs?.[name];
  return artifact && 'info' in artifact ? artifact : undefined;
};
const near = (a: number | null | undefined, b: number, tolerance = 0.15) =>
  a !== null && a !== undefined && Math.abs(a - b) <= tolerance;

/** Sample the actual decoded output, not the JPEG thumbnail. MP4s have faststart. */
async function checkKeyPixels(name: string, outputs: OutputsDTO | null | undefined, expected: number[]) {
  const url = media(outputs)?.url;
  if (!url) return check(name, false, 'no video');
  const response = await fetch(file(url));
  const decode = Bun.spawn([
    'docker', 'compose', 'exec', '-T', 'worker', 'ffmpeg', '-v', 'error', '-i', 'pipe:0',
    '-ss', '2.5', '-frames:v', '1', '-vf', 'crop=240:16:32:192,scale=3:1:flags=neighbor',
    '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1',
  ], { stdin: new Uint8Array(await response.arrayBuffer()), stderr: 'pipe' });
  const rgb = new Uint8Array(await new Response(decode.stdout).arrayBuffer());
  if (await decode.exited) throw new Error(await new Response(decode.stderr).text());
  // The left sample is on the screen, the right one inside the red subject.
  const samples = [...rgb.slice(0, 3), ...rgb.slice(6)];
  check(name, samples.length === 6 && expected.every((v, i) => near(samples[i], v, 15)), samples);
}

/** One pixel of a result as [r, g, b, a], `x` and `y` counted from the top left, `at` seconds in. */
async function pixel(url: string, x: number, y: number, at = 0): Promise<number[]> {
  const bytes = new Uint8Array(await (await fetch(file(url))).arrayBuffer());
  const decode = Bun.spawn([
    'docker', 'compose', 'exec', '-T', 'worker', 'sh', '-c',
    `cat > /tmp/px-$$ && ffmpeg -v error ${at ? `-ss ${at}` : ''} -i /tmp/px-$$ -frames:v 1 -vf format=rgba,crop=1:1:${x}:${y} -f rawvideo pipe:1; rm /tmp/px-$$`,
  ], { stdin: bytes, stderr: 'pipe' });
  return [...new Uint8Array(await new Response(decode.stdout).arrayBuffer())];
}
const looks = (actual: number[], expected: number[]) => expected.every((value, i) => near(actual[i], value, 30));

/* ── Scenarios ───────────────────────────────────────────────────────────── */

/** A Remotion project goes in as an archive and comes out as a node that renders. */
async function remotion(p: Project) {
  const folder = resolve(import.meta.dir, 'remotion-fixture');
  const project: Record<string, Uint8Array> = {};
  for (const path of new Bun.Glob('**/*').scanSync({ cwd: folder })) {
    project[path.replaceAll('\\', '/')] = new Uint8Array(await Bun.file(join(folder, path)).arrayBuffer());
  }
  const send = async (files: Record<string, Uint8Array>): Promise<ProjectUploadDTO> => {
    const archive = zipSync(files);
    const { id, uploadUrl } = await http<{ id: string; uploadUrl: string }>('POST', '/remotion/uploads', { name: 'card.zip', size: archive.length }, 201);
    await fetch(file(uploadUrl), { method: 'PUT', body: archive });
    let answer = await http<ProjectUploadDTO>('POST', `/remotion/uploads/${id}/complete`);
    const deadline = Date.now() + TIMEOUT;
    while (answer.state === 'processing' && Date.now() < deadline) {
      await Bun.sleep(500);
      answer = await http<ProjectUploadDTO>('GET', `/remotion/uploads/${id}`);
    }
    return answer;
  };

  const broken = await send({ 'readme.txt': strToU8('no manifest here') });
  check('remotion: an archive without remppeg.json is refused in words', broken.state === 'error' && broken.error?.includes('remppeg.json'), broken);
  const answer = await send(project);
  check('remotion: an archive becomes a node', answer.state === 'ready' && answer.type === 'remotion:e2e-card', answer);
  if (answer.state !== 'ready') return;
  const known = await http<{ type: string }[]>('GET', '/models');
  check('remotion: the node is listed for every editor', known.some((manifest) => manifest.type === answer.type), known.map((m) => m.type));

  const clip = await p.upload(await fixture('card.mp4', `-f lavfi -i testsrc2=s=320x240:r=25:d=1.2 -f lavfi -i sine=d=1.2 -vf ${mark} -c:v libx264 -pix_fmt yuv420p -c:a aac -shortest`));
  const run = crypto.randomUUID().slice(0, 8);
  await p.save(build(
    ['src', 'source.video', { asset: clip.id }],
    ['card', answer.type!, { title: run, accent: '#00ff00' }, { 'in:clip': 'src.video' }],
    ['tall', answer.type!, { title: run, width: 200, height: 360, fps: 10, duration: 0.5 }],
    // No clip: what the project leaves empty here is really empty.
    ['bare', answer.type!, { title: run, accent: '#00ff00', width: 320, height: 240, fps: 25, duration: 1.2 }],
    ['over', 'composite.overlay', { anchor: 'center', scale: 100, margin: 0 }, { 'in:base': 'src.video', 'in:layer': 'bare.overlay' }],
  ));
  const { jobs, state } = await p.run();
  const failed = jobs.filter((job) => job.status !== 'completed' && job.status !== 'cached').map((job) => [job.nodeId, job.error]);
  const video = media(state.card?.outputs);
  const overlay = media(state.bare?.outputs, 'overlay');
  const poster = media(state.bare?.outputs, 'poster');
  const tall = media(state.tall?.outputs);
  const over = media(state.over?.outputs);
  check('remotion: every output of the project is rendered', video && overlay && poster && tall && over, failed);
  if (!video || !overlay || !poster || !tall || !over) return;
  check(
    'remotion: the frame follows the connected video',
    video.info.width === 320 && video.info.height === 240 && near(video.info.fps, 25) && near(video.info.duration, 1.2),
    video.info,
  );
  check(
    'remotion: the fields of the node set the frame',
    tall.info.width === 200 && tall.info.height === 360 && near(tall.info.fps, 10) && near(tall.info.duration, 0.5),
    tall.info,
  );
  check('remotion: the composition sees that frame', looks(await pixel(tall.url!, 90, 170), [255, 0, 0]) && looks(await pixel(tall.url!, 110, 190), [0, 0, 255]), [await pixel(tall.url!, 90, 170), await pixel(tall.url!, 110, 190)]);
  check('remotion: a transparent output keeps its alpha', overlay.info.pixelFormat?.startsWith('yuva') && (await pixel(poster.url!, 300, 220))[3] === 0 && (await pixel(poster.url!, 40, 40))[3] === 255, [overlay.info.pixelFormat, await pixel(poster.url!, 300, 220)]);
  const [corner, rest, source] = [await pixel(over.url!, 40, 40), await pixel(over.url!, 300, 220), await pixel(media(state.src?.outputs)!.url!, 300, 220)];
  check('remotion: an overlay lies over the video and lets it through', looks(corner, [0, 255, 0]) && looks(rest, source.slice(0, 3)), [corner, rest, source]);
}

const WORDING = registry.all.filter((d) => ['text', 'logic'].includes(d.meta.category)
  || ['source.color', 'value.social-size', 'value.country'].includes(d.id));

/** Those that edit by themselves are exercised together, with what they cut up. */
const EDITING = registry.all.filter((d) => ['video.jump-cut', 'video.montage', 'video.beat-cut', 'reels.face-zoom', 'reels.smart-zoom'].includes(d.id));

/** So are those that make a short video out of nothing, or out of the shape of another. */
const VIRAL = registry.all.filter((d) => ['reels.chat', 'reels.format', 'reels.retention', 'composite.banner', 'composite.beat-zoom', 'video.point-zoom', 'composite.pencil', 'composite.click'].includes(d.id));

/** Those that run a model of their own have a scenario too: they are slow and need a person to look at. */
const MODELS_AND_REELS = registry.all.filter((d) => ['vision', 'reels'].includes(d.meta.category)
  || ['ai.transcribe-local', 'audio.voice-music'].includes(d.id)).filter((d) => !EDITING.includes(d) && !VIRAL.includes(d));

/** Characters have a scenario of their own: their photos are uploaded and prepared first. */
const CHARACTERS = registry.all.filter((d) => d.meta.category === 'character');

/** The same JPEG, saying in its EXIF that it has to be turned: what a phone writes. */
async function turned(source: File, orientation: number): Promise<File> {
  const bytes = new Uint8Array(await source.arrayBuffer());
  const exif = [
    0xff, 0xe1, 0, 34, ...strToU8('Exif'), 0, 0, // the segment
    0x4d, 0x4d, 0, 42, 0, 0, 0, 8, // TIFF, big endian, the directory follows
    0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, orientation, 0, 0, // one entry: the orientation
    0, 0, 0, 0, // no other directory
  ];
  return new File([new Uint8Array([...bytes.slice(0, 2), ...exif, ...bytes.slice(2)])], source.name);
}

/** An agent makes an actor of its own: the prompts for every view and the photos out of the editor. */
async function agentActor(p: Project, source: File) {
  const run = crypto.randomUUID().slice(0, 8);
  const client = new Client({ name: 'e2e', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL('/api/mcp', WEB)));
  const tool = async <T = any>(name: string, args: Record<string, unknown> = {}, refused = false): Promise<T> => {
    const result = await client.callTool({ name, arguments: args });
    const text = (result.content as { text: string }[])[0]!.text;
    if (Boolean(result.isError) !== refused) throw new Error(`${name} → ${text}`);
    return (text.startsWith('{') || text.startsWith('[') ? JSON.parse(text) : text) as T;
  };
  let id: string | undefined;
  try {
    const made = await tool('create_character', { name: `e2e agent actor ${run}`, description: `short black hair, ${run}` });
    id = made.id as string;
    const prompts = await tool<any[]>('character_photo_prompts', { character: id });
    check('mcp actor: every view has an English prompt of its own', prompts.length === 7 && new Set(prompts.map((one) => one.prompt)).size === 7
      && prompts.every((one) => one.prompt.includes(run) && one.aspectRatio && one.have === 0), prompts);

    const asset = await p.upload(source);
    await p.save(build(
      ['place', 'source.image', { asset: asset.id }],
      ['sketch', 'ai.nano-banana', { prompt: `sketch ${run}`, account: null }],
    ));
    await p.run(['sketch'], false, true);
    const draft = await tool('add_character_photos', { character: id, photos: [{ view: 'front', result: { project: p.id, node: 'sketch' } }] }, true);
    check('mcp actor: a draft stand-in is not taken for a photo', draft.error.includes('draft'), draft);

    const filled = await tool('add_character_photos', {
      character: id,
      photos: [{ view: 'face', file: asset.id }, { view: 'full', result: { project: p.id, node: 'place' } }],
    });
    check('mcp actor: photos come from a file and from a result of a node', filled.photos.length === 2
      && filled.photos.every((photo: any) => photo.status === 'ready') && filled.photos[0].view === 'face', filled);
    const shown = await fetch(filled.photos[0].url);
    check('mcp actor: a photo is downloaded by its link', shown.ok && shown.headers.get('content-type') === 'image/jpeg', shown.status);
    const after = await tool<any[]>('character_photo_prompts', { character: id, views: ['face'] });
    check('mcp actor: with photos there the face is told to keep to them', after[0].have === 1 && after[0].prompt.includes('same person'), after);

    const renamed = await tool('update_character', { character: id, name: `e2e renamed actor ${run}` });
    const trimmed = await tool('remove_character_photos', { character: id, photos: [filled.photos[1].id] });
    const listed = (await tool<any[]>('list_characters')).find((one) => one.id === id);
    check('mcp actor: it is renamed, a photo is removed and the list shows it', renamed.name.includes('renamed') && trimmed.photos.length === 1
      && listed?.name === renamed.name && listed.photos.length === 1, [renamed, trimmed, listed]);
  } finally {
    await client.close();
    if (id) await fetch(`${WEB}/api/characters/${id}`, { method: 'DELETE' });
  }
}

/** An actor made in the character editor and drawn in scenes by projects. */
async function characters(p: Project, mock: Mock | null, place: File) {
  const run = crypto.randomUUID().slice(0, 8);
  const { id } = await http<CharacterDTO>('POST', '/characters', { name: `e2e actor ${run}` }, 201);
  let account: string | undefined;
  const get = () => http<CharacterDTO>('GET', `/characters/${id}`);
  const add = async (view: string, source: File) => {
    const photo = await http<{ id: string; uploadUrl: string }>('POST', `/characters/${id}/photos`, { name: source.name, size: source.size, view }, 201);
    const put = await fetch(file(photo.uploadUrl), { method: 'PUT', body: source });
    if (!put.ok) throw new Error(`Upload failed: ${put.status} ${await put.text()}`);
    await http('POST', `/character-photos/${photo.id}/complete`, {});
    return photo.id;
  };
  const prepared = async () => {
    for (const deadline = Date.now() + TIMEOUT; Date.now() < deadline; await Bun.sleep(300)) {
      const character = await get();
      if (character.photos.every((photo) => ['ready', 'error'].includes(photo.status))) return character;
    }
    throw new Error('the photos were not prepared');
  };
  try {
    await http('PATCH', `/characters/${id}`, { description: `red hair, ${run}` });
    const [face, big, clear] = await Promise.all([
      fixture('face.jpg', `-f lavfi -i "testsrc2=s=600x400,${mark}" -frames:v 1`),
      fixture('big.png', `-f lavfi -i "testsrc=s=3000x1500,${mark}" -frames:v 1`),
      fixture('clear.png', `-f lavfi -i "color=c=black@0.0:s=120x80,format=rgba,${mark}" -frames:v 1`),
    ]);
    const ids = {
      face: await add('face', await turned(face, 6)),
      full: await add('full', big),
      other: await add('other', clear),
      broken: await add('back', new File(['not a picture'], 'broken.jpg')),
    };
    const made = await prepared();
    const photo = (name: keyof typeof ids) => made.photos.find((one) => one.id === ids[name]);
    const picture = (name: keyof typeof ids) => {
      const artifact = photo(name)?.artifact;
      return artifact && 'info' in artifact ? artifact : undefined;
    };
    check('character: a photo of a phone is turned upright', picture('face')?.info.width === 400 && picture('face')?.info.height === 600, photo('face'));
    check('character: a large photo is made smaller and becomes a JPEG', picture('full')?.info.width === 2048 && picture('full')?.info.height === 1024 && picture('full')?.mimeType === 'image/jpeg', photo('full'));
    check('character: what is transparent becomes white', !!picture('other') && looks(await pixel(picture('other')!.url!, 60, 40), [255, 255, 255]), photo('other'));
    check('character: a file that is no picture says so', photo('broken')?.status === 'error' && !!photo('broken')?.error, photo('broken'));
    await http('DELETE', `/character-photos/${ids.broken}`);
    await http('DELETE', `/character-photos/${ids.other}`);

    if (mock) {
      account = (await http<KeyAccountDTO>('POST', '/keystore', { provider: 'gemini', name: `e2e character ${run}` }, 201)).id;
      await http('POST', `/keystore/${account}/keys`, { key: `gem-only-${crypto.randomUUID()}` }, 201);
    }
    const background = await p.upload(place);
    const scene = (prompt: string) => ({ ...registry.get('character.scene')!.defaults, account: account ?? null, prompt });
    await p.save(build(
      ['actor', 'character.actor', { character: id }],
      ['place', 'source.image', { asset: background.id }],
      ['plain', 'character.scene', scene(`cafe ${run}`), { 'in:character': 'actor.character' }],
      ['placed', 'character.scene', scene(`room ${run}`), { 'in:character': 'actor.character', 'in:background': 'place.image' }],
    ));
    // Without a provider to ask, the draft render shows that the graph holds together.
    const done = await p.run([], false, !mock);
    const failed = done.jobs.filter((job) => job.status === 'error').map((job) => [job.nodeId, job.error]);
    check('character: both scenes are drawn', done.status === 'completed' && done.state.plain?.outputs?.image?.kind === 'image' && done.state.placed?.outputs?.image?.kind === 'image', [done.issues, failed]);
    if (!mock) return;

    const sent = (text: string) => mock.events.find((e) => e.event === 'submit' && e.provider === 'gemini' && e.input?.[0]?.text?.includes(text));
    const plain = sent(`cafe ${run}`);
    check('character: the model gets the photos and the words', plain?.input.length === 3 && plain.input[1].mime === 'image/jpeg' && plain.input[0].text.includes(`red hair, ${run}`) && plain.format?.aspect_ratio === '9:16', plain);
    const placed = sent(`room ${run}`);
    check('character: the background goes last and gives the shape', placed?.input.length === 4 && placed.input[0].text.includes('Image 3 is the background') && placed.format?.aspect_ratio === '16:9', placed);

    await http('PATCH', `/characters/${id}`, { name: `e2e renamed ${run}` });
    check('character: a new name renders nothing again', !!(await p.state()).plain?.outputs);
    await http('PATCH', `/characters/${id}`, { description: `black hair, ${run}` });
    check('character: new looks do', !(await p.state()).plain?.outputs);
    await http('DELETE', `/characters/${id}`, undefined, 204);
    const gone = await p.start(['plain']);
    check('character: a deleted one is named as the reason', gone.runId === null && gone.issues.some((issue) => issue.message.includes('Персонаж удалён')), gone.issues);
  } finally {
    await fetch(`${WEB}/api/characters/${id}`, { method: 'DELETE' });
    if (account) await http('DELETE', `/keystore/${account}`);
  }
}

/** A photo of a person that comes with a library the ML service installs: nothing is downloaded for the test. */
async function portrait(): Promise<Uint8Array> {
  const process = Bun.spawn(['docker', 'compose', 'exec', '-T', 'ml', 'python', '-c',
    "import matplotlib, sys; sys.stdout.buffer.write(open(matplotlib.get_data_path() + '/sample_data/grace_hopper.jpg', 'rb').read())",
  ], { stderr: 'pipe' });
  const bytes = new Uint8Array(await new Response(process.stdout).arrayBuffer());
  if (await process.exited) throw new Error(await new Response(process.stderr).text());
  return bytes;
}

/** Editing by itself: pauses cut out, a montage, cuts on the beat and the camera lunging at a face. */
async function editing(p: Project, mock: Mock | null) {
  const run = crypto.randomUUID().slice(0, 8);
  const solid = (name: string, color: string) =>
    fixture(name, `-f lavfi -i "color=c=${color}:s=320x240:r=30:d=2,${mark}" -c:v libx264 -preset veryfast -pix_fmt yuv420p`);
  const sentences = 'Hello and welcome. Today we cook some rice. This is the most important secret, never forget it!';
  const person = await portrait();
  const assets = await Promise.all([
    // Two seconds of sound, two of silence, two of sound.
    await fixture('pauses.mp4', `-f lavfi -i "testsrc2=s=320x240:r=30:d=6,${mark}" -f lavfi -i "aevalsrc=0.4*sin(2*PI*440*t)*not(between(t\\,2\\,4)):s=48000:d=6" -c:v libx264 -preset veryfast -pix_fmt yuv420p -c:a aac`),
    await solid('one.mp4', '0xD02010'),
    await solid('two.mp4', '0x10C020'),
    await solid('three.mp4', '0x1020D0'),
    // A thump every half second: 120 beats a minute.
    await fixture('drums.wav', `-f lavfi -i "aevalsrc=if(lt(mod(t+0.3\\,0.5)\\,0.05)\\,0.6*sin(2*PI*150*t)\\,0.002*sin(2*PI*900*t)):s=48000:d=6.${Math.floor(Math.random() * 900)}"`),
    await fixture('flat.wav', `-f lavfi -i "sine=f=300:d=12" -af volume=0.${1 + Math.floor(Math.random() * 8999)}`),
    await fixture('said.wav', `-f lavfi -i "flite=text='${sentences}':voice=slt" -af volume=0.9${Math.floor(Math.random() * 9000)} -ar 48000`),
    // A white square in the middle of the upper part, where the camera aims without a face.
    await fixture('square.mp4', `-f lavfi -i "color=c=black:s=320x240:r=30:d=4,drawbox=x=140:y=80:w=40:h=40:t=fill:color=white,${mark}" -c:v libx264 -preset veryfast -pix_fmt yuv420p`),
    new File([person as Uint8Array<ArrayBuffer>], 'person.jpg'),
  ].map((source) => p.upload(source)));
  const [pauses, one, two, three, drums, flat, said, square, photo] = assets.map((asset) => asset!.id);

  const account = mock ? (await http<KeyAccountDTO>('POST', '/keystore', { provider: 'gemini', name: `e2e zoom ${run}` }, 201)).id : null;
  try {
    if (account) await http('POST', `/keystore/${account}/keys`, { key: `g-zoom-${crypto.randomUUID()}` }, 201);
    const speaker = { 'in:video': 'face.video' };
    const graph = build(
      ['pauses', 'source.video', { asset: pauses }],
      ['one', 'source.video', { asset: one }],
      ['two', 'source.video', { asset: two }],
      ['three', 'source.video', { asset: three }],
      ['drums', 'source.audio', { asset: drums }],
      ['flat', 'source.audio', { asset: flat }],
      ['said', 'source.audio', { asset: said }],
      ['square', 'source.video', { asset: square }],
      ['photo', 'source.image', { asset: photo }],
      // Somebody in the picture who says those sentences.
      ['info', 'value.media-info', {}, { 'in:media': 'said.audio' }],
      ['shown', 'adapter.image-to-video', {}, { 'in:image': 'photo.image', 'param:duration': 'info.duration' }],
      ['face', 'audio.attach', {}, { 'in:video': 'shown.video', 'in:audio': 'said.audio' }],
      ['bare', 'audio.attach', {}, { 'in:video': 'square.video', 'in:audio': 'said.audio' }],

      ['cut', 'video.jump-cut', {}, { 'in:video': 'pauses.video' }],
      ['film', 'video.montage', { order: '3 1', duration: 0.5 }, { 'in:a': 'one.video', 'in:b': 'two.video', 'in:c': 'three.video', 'in:music': 'flat.audio' }],
      ['beat', 'video.beat-cut', { every: '2', seconds: 4 }, { 'in:music': 'drums.audio', 'in:clip.1': 'one.video', 'in:clip.2': 'three.video' }],
      ['lunge', 'reels.face-zoom', { at: '1', follow: 'center', zoom: 100, rise: 0.2, hold: 1, fall: 0.2 }, { 'in:video': 'square.video' }],
      ['close', 'reels.face-zoom', { at: '1', zoom: 60 }, speaker],
      ['smart', 'reels.smart-zoom', { language: 'en' }, speaker],
      ['nobody', 'reels.smart-zoom', { language: 'en', most: 2 }, { 'in:video': 'bare.video' }],
      ['offbeat', 'reels.smart-zoom', { language: 'en', most: 1 }, { 'in:video': 'face.video', 'in:music': 'flat.audio' }],
      ...(account ? [['asked', 'reels.smart-zoom', { account, language: 'en' }, speaker] as Spec] : []),
    );
    const covered = new Set(graph.nodes.map((node) => node.type));
    check('editing: every node that edits is exercised', EDITING.every((d) => covered.has(d.id)), EDITING.filter((d) => !covered.has(d.id)).map((d) => d.id));
    await p.save(graph);
    const { state } = await p.run();
    const out = (id: string, name = 'video') => media(state[id]?.outputs, name);
    const value = (id: string, name: string) => {
      const artifact = state[id]?.outputs?.[name];
      return artifact && 'value' in artifact ? String(artifact.value) : '';
    };
    const long = (id: string) => out(id)?.info.duration ?? 0;
    const dot = async (id: string, x: number, y: number, at: number) => (out(id)?.url ? pixel(out(id)!.url!, x, y, at) : []);

    check('jump cut: the pause is cut out', near(long('cut'), 4.16, 0.25) && near(Number(value('cut', 'removed')), 1.84, 0.25), [long('cut'), state.cut]);
    // Three clips of 2 s and two transitions of half a second.
    check('montage: the clips follow each other in the asked order', near(long('film'), 5, 0.1) && looks(await dot('film', 200, 120, 0.5), [16, 32, 208]) && looks(await dot('film', 200, 120, 2.5), [208, 32, 16]) && looks(await dot('film', 200, 120, 4.5), [16, 192, 32]), [long('film'), state.film]);
    check('montage: the music lies under it', out('film')?.info.hasAudio, state.film);
    check('beat cut: the tempo of the drums is found', near(Number(value('beat', 'tempo')), 120, 3), state.beat);
    // Beats come at 0.2, 0.7, 1.2 s: with a cut on every second one the clips change at 0.2, 1.2, 2.2 s.
    check('beat cut: the clips change on the beats', near(long('beat'), 4, 0.1) && looks(await dot('beat', 200, 120, 0.7), [16, 32, 208]) && looks(await dot('beat', 200, 120, 1.7), [208, 32, 16]), [long('beat'), await dot('beat', 200, 120, 0.7), await dot('beat', 200, 120, 1.7)]);
    const [before, during, after] = [await dot('lunge', 128, 100, 0.5), await dot('lunge', 128, 100, 1.8), await dot('lunge', 128, 100, 3)];
    check('zoom: the camera lunges and comes back', looks(before, [0, 0, 0]) && looks(during, [255, 255, 255]) && looks(after, [0, 0, 0]) && near(long('lunge'), 4, 0.1), [before, during, after, state.lunge]);
    check('zoom: a lunge at a face renders', near(long('close'), long('face'), 0.1), state.close);
    check('smart zoom: applied where the important thing is said', Number(value('smart', 'applied')) >= 1, state.smart);
    check('smart zoom: without a face the video stays as it was', value('nobody', 'applied') === '0' && /лица/.test(value('nobody', 'report')) && near(long('nobody'), long('bare'), 0.05), state.nobody);
    check('smart zoom: without an accent in the music it does not apply', value('offbeat', 'applied') === '0' && /акцент/.test(value('offbeat', 'report')), state.offbeat);
    if (account) check('smart zoom: the model picks the moments', value('asked', 'applied') === '1', state.asked);
  } finally {
    if (account) await http('DELETE', `/keystore/${account}`, undefined, 204);
  }
}

/** A chat that types itself, a check of what loses viewers and the shape of one reel filled with other clips. */
async function viral(p: Project, mock: Mock | null) {
  const run = crypto.randomUUID().slice(0, 8);
  const solid = (name: string, color: string, seconds: number) =>
    fixture(name, `-f lavfi -i "color=c=${color}:s=360x640:r=30:d=${seconds},${mark}" -c:v libx264 -preset veryfast -pix_fmt yuv420p`);
  const person = await portrait();
  const assets = await Promise.all([
    // Three shots of two seconds each, with drums at 120 a minute.
    await fixture('reference.mp4', `-f lavfi -i "color=c=0x801010:s=360x640:r=30:d=2,${mark}" -f lavfi -i "color=c=0x10A010:s=360x640:r=30:d=2" -f lavfi -i "color=c=0xE0E0E0:s=360x640:r=30:d=2" -f lavfi -i "aevalsrc=if(lt(mod(t\\,0.5)\\,0.05)\\,0.6*sin(2*PI*150*t)\\,0.002*sin(2*PI*900*t)):s=48000:d=6" -filter_complex "[0:v][1:v][2:v]concat=n=3:v=1[v]" -map "[v]" -map 3:a -c:v libx264 -preset veryfast -pix_fmt yuv420p -c:a aac`),
    await solid('mine.mp4', '0x1020D0', 4),
    await solid('other.mp4', '0xD0D010', 4),
    new File([person as Uint8Array<ArrayBuffer>], 'person.jpg'),
    // A yellow bar for a banner, and a green disc on nothing with a thump every half second to pulse it.
    await fixture('banner.png', `-f lavfi -i "color=c=0xF0E020:s=600x120,format=rgba,${mark}" -frames:v 1`),
    await fixture('disc.png', `-f lavfi -i "color=c=0x20E040:s=400x400,format=rgba,geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='255*lt(hypot(X-200,Y-200),200)',${mark}" -frames:v 1`),
    await fixture('thumps.wav', `-f lavfi -i "aevalsrc=if(lt(mod(t\\,0.5)\\,0.05)\\,0.6*sin(2*PI*150*t)\\,0.002*sin(2*PI*900*t)):s=48000:d=4.${Math.floor(Math.random() * 900)}"`),
    // A red square at three quarters of the width, for a zoom to find.
    await fixture('spot.mp4', `-f lavfi -i "color=c=0x1020D0:s=360x640:r=30:d=3,drawbox=x=250:y=172:w=40:h=40:color=0xF01010:t=fill,${mark}" -c:v libx264 -preset veryfast -pix_fmt yuv420p`),
  ].map((source) => p.upload(source)));
  const [reference, mine, other, photo, bar, disc, thumps, spot] = assets.map((asset) => asset!.id);

  const account = mock ? (await http<KeyAccountDTO>('POST', '/keystore', { provider: 'gemini', name: `e2e format ${run}` }, 201)).id : null;
  try {
    if (account) await http('POST', `/keystore/${account}/keys`, { key: `g-format-${crypto.randomUUID()}` }, 201);
    const clips = { 'in:reference': 'reference.video', 'in:clip.1': 'mine.video', 'in:clip.2': 'other.video' };
    const graph = build(
      ['reference', 'source.video', { asset: reference }],
      ['mine', 'source.video', { asset: mine }],
      ['other', 'source.video', { asset: other }],
      ['photo', 'source.image', { asset: photo }],
      ['format', 'reels.format', { texts: 'ПЕРВЫЙ\nвторой' }, clips],
      ['bare', 'reels.format', { zooms: false }, { 'in:reference': 'reference.video' }],
      // A face that the camera really comes close to, to be found again.
      ['still', 'adapter.image-to-video', { duration: 5 }, { 'in:image': 'photo.image' }],
      ['lunged', 'reels.face-zoom', { at: '2', rise: 0.4, hold: 3, fall: 0, zoom: 45, easing: 'smooth' }, { 'in:video': 'still.video' }],
      ['read', 'reels.format', { zooms: true }, { 'in:reference': 'lunged.video' }],
      ['chat', 'reels.chat', { script: `Привет! 👀 ${run}\n> Здравствуй\nСмотри, что умею 🔥🇷🇺`, accent: '#FF0000', size: '720x1280', hold: 1 }],
      ['dull', 'reels.retention', {}, { 'in:video': 'still.video' }],
      ['bar', 'source.image', { asset: bar }],
      ['disc', 'source.image', { asset: disc }],
      ['thumps', 'source.audio', { asset: thumps }],
      ['ad', 'composite.banner', { at: 1, duration: 2, margin: 10, width: 80, animation: 'slide' }, { 'in:video': 'mine.video', 'in:banner': 'bar.image' }],
      ['pulsing', 'composite.beat-zoom', { fps: '60', size: '720x1280', scale: 50, zoom: 60, seconds: 3, shape: 'alternate' }, { 'in:image': 'disc.image', 'in:audio': 'thumps.audio' }],
      ['laid', 'composite.overlay', { anchor: 'center', scale: 100, margin: 0 }, { 'in:base': 'mine.video', 'in:layer': 'pulsing.video' }],
      // The same laid back over a video: only the disc covers it.
      ['popped', 'composite.banner', { at: 0, duration: 0, margin: 30, width: 100, animation: 'pop', idle: 'pulse' }, { 'in:video': 'mine.video', 'in:banner': 'pulsing.video' }],
      ['spot', 'source.video', { asset: spot }],
      ['closer', 'video.point-zoom', { point: { x: 75, y: 30 }, zoom: 100, duration: 2 }, { 'in:video': 'spot.video' }],
      ['lined', 'composite.pencil', { from: { x: 25, y: 60 }, to: { x: 75, y: 60 }, mark: 'marker', color: '#FFE000', thickness: 2, at: 1.5 }, { 'in:video': 'mine.video' }],
      ['clicked', 'composite.click', { point: { x: 50, y: 50 }, at: 1.5, size: 20, stay: 0 }, { 'in:video': 'mine.video' }],
      ...(account
        ? [
            ['worded', 'reels.format', { account, zooms: false, texts: 'HELLO' }, clips] as Spec,
            ['seen', 'reels.retention', { account }, { 'in:video': 'reference.video' }] as Spec,
          ]
        : []),
    );
    const covered = new Set(graph.nodes.map((node) => node.type));
    check('viral: every new node is exercised', VIRAL.every((d) => covered.has(d.id)), VIRAL.filter((d) => !covered.has(d.id)).map((d) => d.id));
    await p.save(graph);
    const { state } = await p.run();
    const out = (id: string, name = 'video') => media(state[id]?.outputs, name);
    const value = (id: string, name: string) => {
      const artifact = state[id]?.outputs?.[name];
      return artifact && 'value' in artifact ? String(artifact.value) : '';
    };
    const long = (id: string) => out(id)?.info.duration ?? 0;
    const dot = async (id: string, x: number, y: number, at: number) => (out(id)?.url ? pixel(out(id)!.url!, x, y, at) : []);

    const [first, second, third] = [await dot('format', 30, 200, 1), await dot('format', 30, 200, 3), await dot('format', 30, 200, 5)];
    check('format: the clips take turns in the shots of the reference', near(long('format'), 6, 0.2) && looks(first, [16, 32, 208]) && looks(second, [208, 208, 16]) && looks(third, [16, 32, 208]), [long('format'), first, second, third, state.format]);
    check('format: the cuts and the tempo are told', /склеек: 2/.test(value('format', 'summary')) && /120 BPM/.test(value('format', 'summary')), value('format', 'summary'));
    check('format: without clips there is only the recipe', !out('bare') && JSON.parse(value('bare', 'recipe') || '{}').shots?.length === 3, state.bare);
    const lunge = JSON.parse(value('read', 'recipe') || '{}').shots?.[0]?.zoom;
    check('format: a zoom onto a face is found again', !!lunge && near(lunge.at, 2, 0.5) && near(lunge.amount, 0.45, 0.2), [lunge, state.read]);

    const bubble = await dot('chat', 672, 387, long('chat') - 0.2);
    check('chat story: the messages appear with their sounds', long('chat') > 3 && out('chat')?.info.hasAudio && looks(bubble, [255, 0, 0]) && out('chat')?.info.width === 720, [long('chat'), bubble, state.chat]);
    check('retention: a still and silent video is told so', Number(value('dull', 'problems')) >= 2 && /стоит на месте/.test(value('dull', 'report')) && /нет звука/.test(value('dull', 'report')) && !!out('dull', 'zones'), state.dull);
    if (account) {
      check('format: the words go where the reference had them', /Мест с текстом: 1/.test(value('worded', 'summary')), value('worded', 'summary') || state.worded);
      check('retention: the words on the screen are read', !/нет текста/.test(value('seen', 'report')) && !!value('seen', 'report'), state.seen);
    }
    // Below the middle of a 360×640 frame the bar sits 64 px from the edge; its middle is at y = 547.
    const [early, shown, late] = [await dot('ad', 100, 547, 0.5), await dot('ad', 100, 547, 2), await dot('ad', 100, 547, 3.5)];
    check('banner: it comes, stays and leaves', looks(early, [16, 32, 208]) && looks(shown, [240, 224, 32]) && looks(late, [16, 32, 208]) && near(long('ad'), 4, 0.1), [early, shown, late, state.ad]);
    const pulsing = out('pulsing')?.info;
    check('beat zoom: a transparent video at 60 frames a second', pulsing?.videoCodec === 'prores' && !!pulsing.pixelFormat?.startsWith('yuva') && Math.round(pulsing.fps ?? 0) === 60 && pulsing.hasAudio && near(pulsing.duration ?? 0, 3, 0.1) && near(Number(value('pulsing', 'tempo')), 120, 3), [pulsing, state.pulsing]);
    // The disc is 360 px wide at rest and 576 at its closest: a point 220 px from the middle is bare, then covered.
    const [corner, rest, close] = [await dot('pulsing', 20, 20, 1), await dot('pulsing', 140, 640, 0.1), await dot('pulsing', 140, 640, 0.6)];
    check('beat zoom: the picture grows on the beat and nothing is behind it', corner[3] === 0 && rest[3] === 0 && (close[3] ?? 0) > 200 && looks(close, [32, 224, 64]), [corner, rest, close]);
    const [around, middle] = [await dot('laid', 20, 40, 1), await dot('laid', 180, 320, 1)];
    check('beat zoom: laid over a video by Overlay, only the picture covers it', looks(around, [16, 32, 208]) && looks(middle, [32, 224, 64]), [around, middle, state.laid]);
    check('banner: a transparent clip lets the video show around it', looks(await dot('popped', 20, 40, 1), [16, 32, 208]), [await dot('popped', 20, 40, 1), state.popped]);

    // The square starts at (270, 192); twice as close, it is twice as large and in the middle of the frame.
    const zoomed = [await dot('closer', 270, 192, 0), await dot('closer', 180, 320, 0), await dot('closer', 180, 320, 2.8), await dot('closer', 210, 350, 2.8)];
    check('point zoom: it comes slowly to the spot it was given', looks(zoomed[0]!, [240, 16, 16]) && looks(zoomed[1]!, [16, 32, 208]) && looks(zoomed[2]!, [240, 16, 16]) && looks(zoomed[3]!, [240, 16, 16]) && near(long('closer'), 3, 0.1), [zoomed, state.closer]);
    // The line runs across at y = 384, from x = 90 to 270; the marker is half transparent.
    const lined = [await dot('lined', 180, 384, 1), await dot('lined', 180, 384, 3.5), await dot('lined', 180, 450, 3.5), await dot('lined', 320, 384, 3.5)];
    check('pencil: the line appears when told and stays where it was put', looks(lined[0]!, [16, 32, 208]) && looks(lined[1]!, [128, 122, 110]) && looks(lined[2]!, [16, 32, 208]) && looks(lined[3]!, [16, 32, 208]) && out('lined')?.info.hasAudio && near(long('lined'), 4, 0.1), [lined, state.lined]);
    // The arrow is 72 px tall with its tip on the middle of the frame: (192, 350) is inside it.
    const clicked = [await dot('clicked', 192, 350, 0.2), await dot('clicked', 192, 350, 3)];
    check('cursor click: the arrow arrives at the spot with its sound', looks(clicked[0]!, [16, 32, 208]) && looks(clicked[1]!, [255, 255, 255]) && out('clicked')?.info.hasAudio && near(long('clicked'), 4, 0.1), [clicked, state.clicked]);

    // The recipe unfolds into a project that the editor takes as it is.
    await p.save(formatGraph(recipeSchema.parse(JSON.parse(value('bare', 'recipe')))));
    check('format: the recipe unfolds into a project', true);
  } finally {
    if (account) await http('DELETE', `/keystore/${account}`, undefined, 204);
  }
}

/** Background removal, tracking, captions and the nodes for short vertical videos. */
async function visionAndReels(p: Project) {
  const person = await portrait();
  const text = 'The quick brown fox jumps over the lazy dog. This video has captions.';
  const voice = await fixture('voice.wav', `-f lavfi -i "flite=text='${text}':voice=slt" -af volume=0.9${Math.floor(Math.random() * 9000)} -ar 48000`);
  const still = (name: string, filter: string) => fixture(name, `-loop 1 -r 25 -t 2 -i @in -vf "${filter},${mark}" -c:v libx264 -preset veryfast -pix_fmt yuv420p`, person);
  const solid = (name: string, color: string, size: string) =>
    fixture(name, `-f lavfi -i "color=c=${color}:s=${size}:r=25:d=3,${mark}" -c:v libx264 -preset veryfast -pix_fmt yuv420p`);
  const assets = await Promise.all([
    new File([person as Uint8Array<ArrayBuffer>], 'person.jpg'),
    await still('head.mp4', 'scale=512:600'),
    // The person stands at the left edge of a wide frame, so a camera that follows has to move there.
    await still('wide.mp4', 'scale=-2:360,pad=960:360:40:0:color=0x204080'),
    await solid('red.mp4', 'red', '640x360'),
    await solid('green.mp4', 'green', '640x360'),
    await solid('blue.mp4', 'blue', '360x640'),
    voice,
    await fixture('music.mp3', '-f lavfi -i "sine=f=1000:d=4" -c:a libmp3lame'),
  ].map((source) => p.upload(source)));
  const [pic, head, wide, red, green, blue, speech, music] = assets.map((asset) => asset!.id);

  const cut = { 'in:video': 'head.video' };
  const graph = build(
    ['pic', 'source.image', { asset: pic }],
    ['head', 'source.video', { asset: head }],
    ['wide', 'source.video', { asset: wide }],
    ['red', 'source.video', { asset: red }],
    ['green', 'source.video', { asset: green }],
    ['blue', 'source.video', { asset: blue }],
    ['voice', 'source.audio', { asset: speech }],
    ['music', 'source.audio', { asset: music }],
    ['talk', 'audio.attach', {}, { 'in:video': 'wide.video', 'in:audio': 'voice.audio' }],
    ['cutout', 'vision.remove-image-background', {}, { 'in:image': 'pic.image' }],
    ['tight', 'vision.remove-image-background', { crop: true, background: 'color', color: '#FF00FF' }, { 'in:image': 'pic.image' }],
    ['nobg', 'vision.remove-background', {}, cut],
    ['blurbg', 'vision.remove-background', { background: 'blur', model: 'fast' }, cut],
    ['newbg', 'vision.remove-background', { background: 'media' }, { ...cut, 'in:backdrop': 'green.video' }],
    ['faces', 'vision.track', {}, { 'in:video': 'wide.video' }],
    ['follow', 'vision.reframe', {}, { 'in:video': 'wide.video' }],
    ['split', 'reels.split', { size: '720', blend: 200 }, { 'in:top': 'red.video', 'in:bottom': 'green.video', 'in:head': 'nobg.video' }],
    ['corner', 'reels.head', {}, { 'in:video': 'blue.video', 'in:head': 'nobg.video' }],
    ['fill', 'reels.fill', { size: '720' }, { 'in:video': 'talk.video' }],
    ['punch', 'reels.punch', { every: 0.5, motion: 'smooth' }, { 'in:video': 'blue.video' }],
    ['bar', 'reels.progress', { thickness: 20, color: '#FFFF00' }, { 'in:video': 'blue.video' }],
    ['heard', 'ai.transcribe-local', { language: 'en' }, { 'in:audio': 'voice.audio' }],
    ['subs', 'reels.captions', { language: 'en' }, { 'in:video': 'talk.video' }],
    ['duck', 'audio.voice-music', {}, { 'in:voice': 'voice.audio', 'in:music': 'music.audio' }],
  );
  const covered = new Set(graph.nodes.map((node) => node.type));
  check('vision: every model and reels node is exercised', MODELS_AND_REELS.every((d) => covered.has(d.id)), MODELS_AND_REELS.filter((d) => !covered.has(d.id)).map((d) => d.id));
  await p.save(graph);
  const { jobs, state } = await p.run();
  const failed = jobs.filter((job) => job.status !== 'completed').map((job) => [job.nodeId, job.error]);
  check('vision: the run completes', failed.length === 0, failed);

  const info = (id: string, name?: string) => media(state[id]?.outputs, name)?.info;
  const url = (id: string, name?: string) => media(state[id]?.outputs, name)?.url;
  const value = (id: string, name: string) => {
    const artifact = state[id]?.outputs?.[name];
    return artifact && 'value' in artifact ? String(artifact.value) : '';
  };
  const sample = async (name: string, id: string, x: number, y: number, ok: (rgba: number[]) => boolean, output = 'video', at = 0) => {
    const link = url(id, output);
    if (!link) return check(name, false, 'no file');
    const rgba = await pixel(link, x, y, at);
    check(name, ok(rgba), rgba);
  };

  await sample('vision: the corner of a cut-out is transparent', 'cutout', 4, 4, (c) => c[3]! < 30, 'image');
  await sample('vision: the person in it is not', 'cutout', 256, 450, (c) => c[3]! > 220, 'image');
  check('vision: cropping to the subject makes the picture smaller', (info('tight', 'image')?.width ?? 999) <= 512 && (info('tight', 'image')?.height ?? 999) <= 600, info('tight', 'image'));
  await sample('vision: a video loses its background too', 'nobg', 4, 4, (c) => c[3]! < 30);
  check('vision: a transparent video has a preview for the browser', !!media(state.nobg?.outputs)?.previewUrl);
  check('vision: the matte comes separately', info('nobg', 'matte')?.width === 512, info('nobg', 'matte'));
  await sample('vision: another video can be the background', 'newbg', 4, 4, (c) => looks(c, [0, 128, 0]));
  check('vision: a face is found and followed', /"label":"face"/.test(value('faces', 'data').replaceAll(' ', '')), value('faces', 'data').slice(0, 300));
  check('vision: the camera crops to 9:16', info('follow')?.width === 202 && info('follow')?.height === 360, info('follow'));
  await sample('vision: and looks at the person, not the middle', 'follow', 101, 300, (c) => !looks(c, [32, 64, 128]));

  check('reels: the split is a vertical video', info('split')?.width === 720 && info('split')?.height === 1280, info('split'));
  await sample('reels: one video on top', 'split', 40, 100, (c) => looks(c, [255, 0, 0]));
  await sample('reels: another at the bottom', 'split', 40, 1180, (c) => looks(c, [0, 128, 0]));
  await sample('reels: they fade into each other', 'split', 40, 640, (c) => c[0]! > 60 && c[0]! < 200 && c[1]! > 25 && c[1]! < 105);
  await sample('reels: the head stands in the corner', 'corner', 260, 620, (c) => !looks(c, [0, 0, 255]));
  await sample('reels: and leaves the rest alone', 'corner', 40, 100, (c) => looks(c, [0, 0, 255]));
  check('reels: a wide video fills a vertical frame', info('fill')?.width === 720 && info('fill')?.height === 1280 && info('fill')?.hasAudio, info('fill'));
  check('reels: zooming keeps the size and the length', info('punch')?.width === 360 && near(info('punch')?.duration, 3), info('punch'));
  await sample('reels: the progress bar grows with the video', 'bar', 20, 5, (c) => looks(c, [255, 255, 0]), 'video', 2);
  await sample('reels: and has not reached the end', 'bar', 340, 5, (c) => looks(c, [0, 0, 255]), 'video', 2);
  check('reels: speech is written down', /fox|dog|captions/i.test(value('heard', 'text')) && value('heard', 'srt').includes('-->'), value('heard', 'text'));
  check('reels: captions come with the words', /fox|dog|captions/i.test(value('subs', 'text')) && info('subs')?.width === 960, value('subs', 'text'));
  const spoken = info('voice', 'audio')?.duration ?? 0;
  check('voice over music: the mix is as long as the speech and its tail', near(info('duck', 'audio')?.duration, spoken + 2, 0.3), [info('duck', 'audio')?.duration, spoken]);
  check('voice over music: the ducked music comes separately', near(info('duck', 'music')?.duration, spoken + 2, 0.3), info('duck', 'music'));

  await p.save(build(
    ['blue', 'source.video', { asset: blue }],
    ['raw', 'source.video', { asset: head }],
    ['bad', 'reels.head', {}, { 'in:video': 'blue.video', 'in:head': 'raw.video' }],
  ));
  const refused = await p.run();
  check('reels: a head with a background is refused in words', refused.jobs.some((job) => job.nodeId === 'bad' && job.error?.includes('без фона')), refused.jobs.map((job) => job.error));
}

/** Text and conditions are computed by the API itself; here they also drive a render. */
/** Cutting into parts: at silences of made-up sound, and by the meaning of real speech. */
async function splitting(p: Project, { events }: Mock) {
  // Nine seconds of tone with two pauses, a little off the thirds.
  const beeps = `-f lavfi -i "aevalsrc=0.4*sin(2*PI*440*t)*not(between(t\\,2.4\\,3.0)+between(t\\,6.2\\,6.8)):s=48000:d=9"`;
  const picture = `-f lavfi -i "testsrc2=s=320x240:r=30:d=9,${mark}"`;
  const talk = ['The first part is about cats. Cats sleep all day.', 'Now we speak about rockets. Rockets fly to the moon.'];
  const [clip, track, speech] = await Promise.all([
    fixture('beeps.mp4', `${picture} ${beeps} -c:v libx264 -preset veryfast -pix_fmt yuv420p -c:a aac`),
    fixture('short.wav', '-f lavfi -i "sine=f=300:d=5"'),
    fixture('talk.wav', `-f lavfi -i "flite=text='${talk.join(' ')}':voice=slt" -af volume=0.9${Math.floor(Math.random() * 9000)} -ar 48000`),
  ].map((file) => file.then((f) => p.upload(f))));

  const run = crypto.randomUUID().slice(0, 8);
  const { id: gemini } = await http<KeyAccountDTO>('POST', '/keystore', { provider: 'gemini', name: `e2e split ${run}` }, 201);
  try {
    await http('POST', `/keystore/${gemini}/keys`, { key: `g-split-${crypto.randomUUID()}` }, 201);
    await p.save(build(
      ['clip', 'source.video', { asset: clip!.id }],
      ['short', 'source.audio', { asset: track!.id }],
      ['speech', 'source.audio', { asset: speech!.id }],
      ['cut', 'video.split-silence', { parts: 3 }, { 'in:video': 'clip.video' }],
      ['wrong', 'video.split-silence', { parts: 2 }, { 'in:video': 'clip.video', 'in:audio': 'short.audio' }],
      // A video that lasts as long as the speech, to be cut by it.
      ['still', 'source.color', { color: `#10203${run.slice(0, 1)}`, width: 320, height: 240 }],
      ['long', 'adapter.image-to-video', {}, { 'in:image': 'still.image', 'param:duration': 'info.duration' }],
      ['info', 'value.media-info', {}, { 'in:media': 'speech.audio' }],
      ['topics', 'ai.split-meaning', { account: gemini, parts: 2, language: 'en', look: `run ${run}`, tolerance: 200 }, { 'in:video': 'long.video', 'in:audio': 'speech.audio' }],
      ['second', 'video.fade', {}, { 'in:video': 'topics.part.2' }],
      ['themes', 'ai.video-topic-splitter', { account: gemini, topics: 2, language: 'en', tolerance: 200 }, { 'in:video': 'long.video', 'in:audio': 'speech.audio' }],
    ));
    const { state } = await p.run();
    const part = (id: string, i: number) => media(state[id]?.outputs, `part.${i}`)?.info.duration ?? 0;
    const text = (id: string, name: string) => {
      const artifact = state[id]?.outputs?.[name];
      return artifact && 'value' in artifact ? String(artifact.value) : '';
    };
    const cuts = text('cut', 'cuts').split(', ').map(Number);
    check('split: the cuts fall in the pauses', cuts.length === 2 && cuts[0]! >= 2.4 && cuts[0]! <= 3 && cuts[1]! >= 6.2 && cuts[1]! <= 6.8, [cuts, state.cut]);
    const lengths = [1, 2, 3].map((i) => part('cut', i));
    check('split: the parts are what lies between the cuts', near(lengths[0], cuts[0]!, 0.06) && near(lengths[1], cuts[1]! - cuts[0]!, 0.06) && near(lengths.reduce((a, b) => a + b), 9, 0.1), lengths);
    check('split: a track of another length is refused', /Длины не совпадают/.test(state.wrong?.error ?? ''), state.wrong);
    const length = media(state.long?.outputs)?.info.duration ?? 0;
    const halves = [part('topics', 1), part('topics', 2)];
    check('split: speech is cut into parts with titles', halves.every((h) => h > 1) && near(halves[0]! + halves[1]!, length, 0.1) && text('topics', 'title.1') === 'part 1' && text('topics', 'title.2') === 'part 2', [halves, length, state.topics]);
    const asked = events.find((e) => e.event === 'submit' && e.input?.system_instruction?.includes(`run ${run}`));
    check('split: the model is given numbered sentences with their times', /^1 \[0:00\] .*cats/i.test(asked?.input.text ?? '') && /rockets/i.test(asked?.input.text ?? ''), asked?.input.text);
    const themes = [1, 2].map((i) => media(state.themes?.outputs, `topic.${i}`)?.info.duration ?? 0);
    check('split: each topic is glued from its places of the video', themes.every((t) => t > 1) && near(themes[0]! + themes[1]!, length, 0.15) && text('themes', 'title.1') === 'found 1' && text('themes', 'title.2') === 'found 2', [themes, length, state.themes]);
    check('split: a part feeds the next node', near(media(state.second?.outputs)?.info.duration, halves[1]!, 0.1), [media(state.second?.outputs)?.info, halves]);
  } finally {
    await http('DELETE', `/keystore/${gemini}`, undefined, 204);
  }
}

/** A text sorted into topics by each of the services that have language models. */
async function topicSplitting(p: Project, { events }: Mock) {
  const run = crypto.randomUUID().slice(0, 8);
  const text = `Price is ten ${run}. We ship on Monday. The price may change. Delivery is free.`;
  const services = { gemini: 'g', huggingface: 'hf', apipass: 'api', tooken: 'tk', fal: 'fal', replicate: 'rep' } as const;
  const accounts = new Map<string, string>();
  try {
    for (const [provider, prefix] of Object.entries(services)) {
      const { id } = await http<KeyAccountDTO>('POST', '/keystore', { provider, name: `e2e topics ${provider} ${run}` }, 201);
      accounts.set(provider, id);
      await http('POST', `/keystore/${id}/keys`, { key: `${prefix}-topics-${crypto.randomUUID()}` }, 201);
    }
    await p.save(build(
      ['text', 'value.text', { value: text }],
      ...Object.keys(services).map((service): Spec => [service, 'ai.topic-splitter', { service, topics: 2, account: accounts.get(service) }, { 'in:text': 'text.value' }]),
      ['named', 'ai.topic-splitter', { topics: 3, names: 'Price\nDelivery', account: accounts.get('gemini') }, { 'in:text': 'text.value' }],
      ['shout', 'text.case', { mode: 'upper' }, { 'in:text': 'gemini.topic.2' }],
      // A key is never sent to a service it does not belong to.
      ['wrong', 'ai.topic-splitter', { service: 'gemini', topics: 2, model: `wrong-${run}`, account: accounts.get('fal') }, { 'in:text': 'text.value' }],
    ));
    const { state } = await p.run();
    const said = (id: string, name: string) => {
      const artifact = state[id]?.outputs?.[name];
      return artifact && 'value' in artifact ? String(artifact.value) : undefined;
    };
    for (const service of Object.keys(services)) {
      check(
        `topics: ${service} sorts the text, each topic gathered from the whole of it`,
        said(service, 'topic.1') === `Price is ten ${run}.\n\nThe price may change.` && said(service, 'topic.2') === 'We ship on Monday.\n\nDelivery is free.' && said(service, 'title.2') === 'found 2',
        state[service],
      );
    }
    check('topics: named ones keep their names, the rest is named by the model', said('named', 'title.1') === 'Price' && said('named', 'title.2') === 'Delivery' && said('named', 'title.3') === 'found 3' && said('named', 'topic.3') === 'The price may change.', state.named);
    check('topics: a topic feeds the next node', said('shout', 'text') === 'WE SHIP ON MONDAY.\n\nDELIVERY IS FREE.', state.shout);
    const leaked = events.filter((e) => e.event === 'submit' && e.model === `wrong-${run}`);
    check('topics: an account of another service is refused', /от fal\.ai, а нужен Google Gemini/.test(state.wrong?.error ?? '') && leaked.length === 0, [state.wrong, leaked]);
  } finally {
    for (const id of accounts.values()) await http('DELETE', `/keystore/${id}`, undefined, 204);
  }
}

async function wording(p: Project) {
  const salt = crypto.randomUUID().slice(0, 8);
  const graph = build(
    ['raw', 'value.text', { value: `  раз два три четыре ${salt}  ` }],
    ['cut', 'text.trim', { unit: 'words', limit: 2, ellipsis: true }, { 'in:text': 'raw.value' }],
    ['info', 'text.info', {}, { 'in:text': 'raw.value' }],
    ['many', 'logic.compare', { b: 3 }, { 'param:a': 'info.words' }],
    ['word', 'logic.compare-text', { operation: 'contains', b: 'два' }, { 'param:a': 'cut.text' }],
    ['both', 'logic.boolean', {}, { 'param:a': 'many.result', 'param:b': 'word.result' }],
    ['seconds', 'logic.if-number', { then: 1, otherwise: 3 }, { 'param:condition': 'both.result' }],
    ['mood', 'logic.if-text', { then: 'много', otherwise: 'мало' }, { 'param:condition': 'both.result' }],
    ['line', 'text.template', { template: '{1|upper} — {2}, {3:1} c' }, { 'in:value.1': 'cut.text', 'in:value.2': 'mood.value', 'in:value.3': 'seconds.value' }],
    ['loud', 'text.case', {}, { 'in:text': 'mood.value' }],
    ['swap', 'text.replace', { find: 'много', replacement: '42' }, { 'in:text': 'mood.value' }],
    ['count', 'text.to-number', {}, { 'in:text': 'swap.text' }],
    ['pick', 'text.split', { separator: 'custom', custom: '—', index: -1 }, { 'in:text': 'line.text' }],
    ['all', 'text.join', { separator: 'comma' }, { 'in:part.1': 'loud.text', 'in:part.2': 'count.value', 'in:part.3': 'pick.part' }],
    ['short', 'adapter.image-to-video', {}, { 'in:image': 'paint.image', 'param:duration': 'seconds.value' }],
    ['sign', 'composite.text', {}, { 'in:video': 'short.video', 'param:text': 'all.text' }],
    ['size', 'value.social-size', { format: 'tiktok' }],
    // The blue channel differs from run to run, so that the picture is never found in the cache.
    ['paint', 'source.color', { color: `#FF00${salt.slice(0, 1)}0` }, { 'param:width': 'size.width', 'param:height': 'size.height' }],
    ['where', 'value.country', { country: 'JP', width: 400 + (parseInt(salt.slice(1, 3), 16) % 100) * 4 }],
    ['about', 'text.template', { template: `{1}: {2} ({3}) ${salt}` }, { 'in:value.1': 'where.name', 'in:value.2': 'where.language', 'in:value.3': 'size.ratio' }],
  );
  const covered = new Set(graph.nodes.map((node) => node.type));
  check('text: every text and logic node is exercised', WORDING.every((d) => covered.has(d.id)), WORDING.filter((d) => !covered.has(d.id)).map((d) => d.id));
  await p.save(graph);
  const { status, jobs, state } = await p.run();
  const value = (id: string, name: string) => {
    const artifact = state[id]?.outputs?.[name];
    return artifact && 'value' in artifact ? artifact.value : undefined;
  };
  check('text: the chain of conditions and templates comes out right', value('line', 'text') === 'РАЗ ДВА… — много, 1.0 c', [value('line', 'text'), state.line]);
  check('text: parts, numbers and cases are joined', value('all', 'text') === 'МНОГО, 42, много, 1.0 c', value('all', 'text'));
  // Pictures, renders and whatever waits for one of them go through the queue; the rest is answered at once.
  check('text: only the pictures needed a worker', jobs.every((job) => ['short', 'sign', 'paint', 'where', 'about'].includes(job.nodeId)), jobs.map((job) => job.nodeId));
  const painted = media(state.paint?.outputs, 'image');
  check('color: a picture of the size the network asks for', painted?.info.width === 1080 && painted.info.height === 1920, painted?.info);
  if (painted?.url) {
    const dot = await pixel(painted.url, 500, 900);
    check('color: of the chosen colour', looks(dot, [255, 0, parseInt(`${salt.slice(0, 1)}0`, 16)]), dot);
  }
  const flag = media(state.where?.outputs, 'flag');
  check('country: the flag is drawn at the asked size', !!flag && flag.info.height === (flag.info.width ?? 0) * 0.75, flag?.info);
  if (flag?.url) {
    const [w, h] = [flag.info.width!, flag.info.height!];
    const [middle, corner] = [await pixel(flag.url, w / 2, h / 2), await pixel(flag.url, 5, 5)];
    check('country: and it is the flag of Japan', looks(middle, [188, 0, 45]) && looks(corner, [255, 255, 255]), [middle, corner]);
  }
  check('country: the name and the language are told', value('about', 'text') === `Япония: японский (9:16) ${salt}`, value('about', 'text'));
  check('text: a condition sets the length of a render', status === 'completed' && near(media(state.sign?.outputs)?.info.duration, 1), [status, media(state.sign?.outputs)?.info]);
}

/**
 * The sound library of the run: stand-ins sealed with a password made up here, put where they take
 * the place of the real ones, whose password no test knows.
 */
async function ownSounds(p: Project) {
  // Silent but for a click where the real hit of a blow is, so that its placement can be heard.
  const click = await fixture('click.mp3', '-f lavfi -i "sine=f=900:d=2.64" -af "volume=0:enable=\'not(between(t,0.035,0.075))\'"');
  const rise = await fixture('rise.mp3', '-f lavfi -i "sine=f=500:d=3.24"');
  const sounds = new Map<string, Buffer>();
  for (const { id } of SOUNDS) sounds.set(id, Buffer.from(await (id === 'hit-1' ? click : rise).arrayBuffer()));
  const password = `e2e ${crypto.randomUUID()}`;
  // A flash of white on black stands for every transition clip.
  const flash = await fixture('flash.mp4', '-f lavfi -i "color=black:s=320x180:r=24:d=2.1" -vf "drawbox=w=iw:h=ih:c=white:t=fill:enable=\'between(t,0.3,0.6)\'" -c:v libx264 -pix_fmt yuv420p');
  const clips = new Map<string, Buffer>();
  for (const { id } of CLIPS) clips.set(id, Buffer.from(await flash.arrayBuffer()));
  const sealed = await writePack(sounds, password);
  const packs = { 'sfx.pack': sealed, 'transitions.pack': await writePack(clips, password, readPack(sealed).header.salt) };
  for (const [name, pack] of Object.entries(packs)) {
    const put = Bun.spawn(['docker', 'compose', 'exec', '-T', 'api', 'sh', '-c', `cat > /keystore/${name}`], { stdin: pack, stderr: 'pipe' });
    if (await put.exited) throw new Error(await new Response(put.stderr).text());
  }

  await http('DELETE', '/license', undefined, 200);
  await http('POST', '/license', { password: `${password}!` }, 403);
  // A gain of its own each run, or the answer would come from the cache.
  await p.save(build(['library', 'source.sfx', { sound: 'riser-3', gain: -Math.random() }]));
  const locked = await p.run();
  check('license: the library is closed without its password', /не активирована/.test(locked.state.library?.error ?? ''), locked.state.library);
  const opened = await http<LicenseDTO>('POST', '/license', { password }, 200);
  check('license: its password opens it', opened.activated && opened.sounds === SOUNDS.length && opened.transitions === CLIPS.length, opened);
  return async () => {
    await http('DELETE', '/license', undefined, 200);
    await Bun.$`docker compose exec -T api rm -f /keystore/sfx.pack /keystore/transitions.pack`.quiet();
  };
}

async function everyNode(p: Project, clip: File, silent: File, tone: File, picture: File) {
  const closeSounds = await ownSounds(p);
  const [a, b, sound, image] = await Promise.all([clip, silent, tone, picture].map((source) => p.upload(source)));
  const src = { 'in:video': 'src.video' };
  // Noise does not compress: far more than a megabyte, so that fitting it takes real work.
  const noisy = await p.upload(await fixture('noisy.mp4', `-f lavfi -i "testsrc2=s=1280x720:r=30:d=8,noise=alls=30:allf=t+u,${mark}" -f lavfi -i "sine=f=500:d=8" -c:v libx264 -preset ultrafast -crf 23 -pix_fmt yuv420p -c:a aac`));
  const loud = { 'in:audio': 'tone.audio' };
  const hiss = `0.0${2000 + Math.floor(Math.random() * 999)}*(random(0)-0.5)`;
  const hissy = await p.upload(await fixture('hissy.wav', `-f lavfi -i "aevalsrc=${hiss}+between(t\\,1\\,2)*0.3*sin(2*PI*300*t):s=48000:d=3"`));
  const graph = build(
    ['noisy', 'source.video', { asset: noisy.id }],
    ['fit', 'output.compress-video', { size: 1 }, { 'in:video': 'noisy.video' }],
    ['lighter', 'output.compress-video', { mode: 'quality', quality: 'small', codec: 'h265' }, { 'in:video': 'noisy.video' }],
    ['fits', 'output.compress-video', { size: 100 }, src],
    ['thumb', 'output.compress-image', { quality: 40, side: 100 }, { 'in:image': 'pic.image' }],
    ['webp', 'output.compress-image', { format: 'webp' }, { 'in:image': 'pic.image' }],
    ['mp3', 'output.compress-audio', { bitrate: '64', mono: true }, loud],
    ['aac', 'output.compress-audio', { format: 'm4a' }, loud],
    ['opus', 'output.compress-audio', { format: 'ogg' }, loud],
    ['src', 'source.video', { asset: a!.id }],
    ['mute', 'source.video', { asset: b!.id }],
    ['tone', 'source.audio', { asset: sound!.id }],
    ['pic', 'source.image', { asset: image!.id }],
    ['two', 'value.number', { value: 2 }],
    ['half', 'value.math', { operation: 'divide', b: 4 }, { 'param:a': 'two.value' }],
    ['title', 'value.text', { value: "It's 100%: «тест», [a];b\\n" }],
    ['info', 'value.media-info', {}, { 'in:media': 'trim.video' }],
    ['label', 'adapter.number-to-text', { template: '{value} px' }, { 'in:number': 'info.width' }],
    ['trim', 'video.trim', { start: 1, end: 3 }, src],
    ['copy', 'video.trim', { start: 0, end: 2, accurate: false }, src],
    // Where to cut may come by wires: from 2 s to the end of the video, and up to the length of another one.
    ['tail', 'video.trim', { end: 0 }, { 'in:video': 'src.video', 'param:start': 'two.value' }],
    ['upto', 'video.trim', { start: 0.5 }, { 'in:video': 'src.video', 'param:end': 'info.duration' }],
    ['concat', 'video.concat', {}, { 'in:a': 'src.video', 'in:b': 'mute.video', 'in:c': 'trim.video' }],
    ['reel', 'video.concat', { fit: 'cover' }, { 'in:a': 'trim.video', 'in:b': 'copy.video', 'in:c': 'mute.video', 'in:d': 'trim.video', 'in:f': 'src.video' }],
    ['playlist', 'audio.sequence', {}, { 'in:a': 'tone.audio', 'in:b': 'audio.audio', 'in:c': 'tone.audio', 'in:d': 'volume.audio', 'in:e': 'audio.audio' }],
    ['xfade', 'video.crossfade', { duration: 0.5 }, { 'in:a': 'trim.video', 'in:b': 'mute.video' }],
    ['whoosh', 'video.crossfade', { duration: 0.5, sfx: 'hit-1', sfxGain: 0 }, { 'in:a': 'wall.video', 'in:b': 'wall.video' }],
    ['own', 'video.crossfade', { duration: 0.5 }, { 'in:a': 'trim.video', 'in:b': 'mute.video', 'in:sound': 'library.audio' }],
    ['library', 'source.sfx', { sound: 'riser-3' }],
    ['designed', 'audio.sound-design', { moments: '1', clicks: '0.5' }, src],
    ['dry', 'audio.dry-voice', {}, { 'in:audio': 'audio.audio' }],
    ['placed', 'audio.stereo-position', { place: 'hall', scene: [{ x: -0.2, y: 0 }, { x: 0.3, y: 0.5 }, { x: 0, y: -0.5 }] }, { 'in:a': 'tone.audio', 'in:b': 'library.audio', 'in:c': 'audio.audio' }],
    ['left', 'audio.stereo-position', { place: 'field', scene: [{ x: -0.2, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 0 }] }, { 'in:a': 'tone.audio' }],
    ['speed', 'video.speed', {}, { ...src, 'param:factor': 'two.value' }],
    ['slow', 'video.speed', {}, { ...src, 'param:factor': 'half.value' }],
    ['fade', 'video.fade', {}, src],
    ['resize', 'video.resize', { width: 300, height: 401, fit: 'cover' }, src],
    ['crop', 'video.crop', { left: 25, right: 25, top: 10 }, src],
    ['rotate', 'video.rotate', { angle: '90', flipX: true }, src],
    ['grade', 'color.grade', { saturation: 0, temperature: 4000, hue: 20 }, src],
    ['shake', 'video.handheld', {}, src],
    // A plain white picture: wherever the camera goes, no edge of it may show.
    ['white', 'source.color', { color: `#FFFFF${mark.slice(-1)}`, width: 320, height: 240 }],
    ['wall', 'adapter.image-to-video', { duration: 3 }, { 'in:image': 'white.image' }],
    ['wild', 'video.handheld', { style: 'running', amount: 300, rotation: 200 }, { 'in:video': 'wall.video' }],
    ['burn', 'video.fx-transition', { style: 'burn-07' }, { 'in:a': 'scarlet.video', 'in:b': 'scarlet.video' }],
    ['leaked', 'video.fx-transition', { style: 'leak-1', sfx: 'hit-1' }, { 'in:a': 'scarlet.video', 'in:b': 'wall.video' }],
    ['bounce', 'video.fx-transition', { style: 'bounce-up-left' }, { 'in:a': 'scarlet.video', 'in:b': 'wall.video' }],
    ['blur', 'color.blur', { radius: 4 }, src],
    ['glass', 'optics.lens', { base: 'vintage', grain: 0 }],
    ['red', 'source.color', { color: `#D0201${mark.slice(-1)}`, width: 320, height: 240 }],
    ['scarlet', 'adapter.image-to-video', { duration: 2 }, { 'in:image': 'red.image' }],
    ['optic', 'optics.camera', {}, { 'in:video': 'scarlet.video', 'in:lens': 'glass.lens' }],
    ['action', 'optics.camera', { camera: 'gopro' }, src],
    ['overlay', 'composite.overlay', { opacity: 60 }, { 'in:base': 'src.video', 'in:layer': 'pic.image' }],
    ['pip', 'composite.overlay', { anchor: 'center' }, { 'in:base': 'src.video', 'in:layer': 'mute.video' }],
    ['text', 'composite.text', {}, { ...src, 'param:text': 'title.value' }],
    ['caption', 'composite.text', { position: 'top' }, { ...src, 'param:text': 'label.text' }],
    ['key', 'composite.chromakey', {}, { 'in:foreground': 'mute.video', 'in:background': 'pic.image' }],
    ['solid', 'composite.chromakey', { fill: '#0000FF', despill: 'green', expand: -2, feather: 1.5 }, { 'in:foreground': 'mute.video' }],
    ['matte', 'composite.chroma-matte', { expand: 2, feather: 1 }, { 'in:foreground': 'mute.video' }],
    ['luma', 'composite.luma-matte', { invert: true }, { 'in:video': 'matte.video' }],
    ['masked', 'composite.mask', { fill: '#0000FF', invert: true }, { 'in:foreground': 'mute.video', 'in:mask': 'luma.video' }],
    ['shortbg', 'composite.chromakey', { despill: 'blue', fit: 'contain' }, { 'in:foreground': 'src.video', 'in:background': 'mute.video' }],
    ['stencil', 'composite.mask', {}, { 'in:foreground': 'src.video', 'in:background': 'trim.video', 'in:mask': 'pic.image' }],
    ['audio', 'adapter.extract-audio', {}, src],
    ['volume', 'audio.volume', { gain: -6, fadeIn: 0.5, fadeOut: 0.5 }, { 'in:audio': 'audio.audio' }],
    ['loud', 'audio.loudness', {}, { 'in:audio': 'tone.audio' }],
    ['mix', 'audio.mix', {}, { 'in:a': 'volume.audio', 'in:b': 'loud.audio' }],
    ['faster', 'audio.speed', { factor: 2 }, { 'in:audio': 'audio.audio' }],
    ['higher', 'audio.pitch', { semitones: 7 }, { 'in:audio': 'tone.audio' }],
    ['picked', 'audio.random-start', { margin: 50, length: 1 }, { 'in:audio': 'audio.audio' }],
    ['boom', 'audio.tone', {}, { 'in:audio': 'tone.audio' }],
    ['dull', 'audio.cut', {}, { 'in:audio': 'tone.audio' }],
    ['phone', 'audio.voice-effect', { amount: 80 }, { 'in:audio': 'tone.audio' }],
    ['wide', 'audio.stereo', {}, { 'in:audio': 'tone.audio' }],
    ['eq', 'audio.equalizer', { bands: [0, 0, -18, -18, -18, 0, 0, 0, 0, 0] }, { 'in:audio': 'tone.audio' }],
    ['squash', 'audio.compressor', { threshold: -40, ratio: 20, makeup: 0 }, { 'in:audio': 'tone.audio' }],
    // Hiss all the way through, and a tone in the middle second of three.
    ['hissy', 'source.audio', { asset: hissy.id }],
    ['cleaned', 'audio.denoise', {}, { 'in:audio': 'hissy.audio' }],
    ['clipped', 'audio.trim', { start: 1, end: 2.5, fadeOut: 0.5 }, { 'in:audio': 'tone.audio' }],
    ['attach', 'audio.attach', { mode: 'mix' }, { ...src, 'in:audio': 'mix.audio' }],
    ['loop', 'audio.attach', { loop: true }, { 'in:video': 'mute.video', 'in:audio': 'tone.audio' }],
    ['swap', 'audio.attach', {}, { ...src, 'in:audio': 'higher.audio' }],
    ['frame', 'adapter.extract-frame', { time: 99 }, src],
    ['still', 'adapter.image-to-video', { duration: 1.5 }, { 'in:image': 'frame.image' }],
    ['zoom', 'adapter.image-to-video', { duration: 1, zoom: 20 }, { 'in:image': 'pic.image' }],
    ['wave', 'adapter.waveform', {}, { 'in:audio': 'tone.audio' }],
    ['h264', 'output.export', {}, src],
    ['h265', 'output.export', { format: 'mp4-h265', quality: 'small' }, src],
    ['vp9', 'output.export', { format: 'webm-vp9', quality: 'small', fps: '24' }, { 'in:video': 'trim.video' }],
    ['prores', 'output.export', { format: 'mov-prores' }, src],
    ['gif', 'output.gif', { width: 160 }, src],
    ['halves', 'video.split-silence', { parts: 2 }, src],
  );
  const covered = new Set(graph.nodes.map((node) => node.type));
  // Those that cost money have a scenario of their own.
  const local = registry.all.filter((definition) => definition.runtime !== 'remote' && definition.meta.category !== 'project'
    && !MODELS_AND_REELS.includes(definition) && !WORDING.includes(definition) && !EDITING.includes(definition) && !VIRAL.includes(definition)
    && !CHARACTERS.includes(definition));
  check('nodes: every registered node is exercised', local.every((d) => covered.has(d.id)), local.filter((d) => !covered.has(d.id)).map((d) => d.id));
  await p.save(graph);
  const { status, jobs, state } = await p.run();
  check('nodes: the run completes', status === 'completed', status);
  for (const job of jobs) {
    if (job.status === 'completed') continue;
    const trace = p.events.flatMap((e) => (e.type === 'job' && e.job.id === job.id ? [`${e.job.status} ${Math.round(e.job.progress)} ${e.job.worker}`] : []));
    check(`nodes: ${job.nodeId} ended as completed`, false, { error: job.error, trace });
  }
  check('nodes: work is spread over replicas', new Set(jobs.map((job) => job.worker)).size > 1, jobs.map((j) => j.worker));

  const out = (id: string, name?: string) => media(state[id]?.outputs, name)?.info;
  /** The pitch of a tone over its first two seconds, counted from the times it crosses zero. */
  const hertz = async (id: string, name?: string) => {
    const bytes = new Uint8Array(await (await fetch(file(media(state[id]?.outputs, name)!.url!))).arrayBuffer());
    const pcm = new Int16Array(await (await fixture('pitch.raw', '-i @in -map 0:a:0 -t 2 -ac 1 -ar 8000 -f s16le', bytes)).arrayBuffer());
    const rises = pcm.reduce((count, sample, i) => count + (i > 0 && pcm[i - 1]! < 0 && sample >= 0 ? 1 : 0), 0);
    return rises / (pcm.length / 8000);
  };
  // One after the other: both go through the same file in the container.
  const [before, wanted, after] = [await hertz('src'), await hertz('higher', 'audio'), await hertz('swap')];
  check('nodes: the sound of a video is replaced with the new one', near(after, wanted, 5) && Math.abs(after - before) > 50, { before, wanted, after });
  const length = (id: string, seconds: number, name?: string) =>
    check(`nodes: ${id} lasts ${seconds}s`, near(out(id, name)?.duration, seconds), out(id, name));
  const size = (id: string, w: number, h: number) =>
    check(`nodes: ${id} is ${w}×${h}`, out(id)?.width === w && out(id)?.height === h, out(id));
  length('trim', 2);
  length('tail', 2);
  length('upto', 1.5);
  length('concat', 4 + 3 + 2);
  length('reel', 2 + 2 + 3 + 2 + 4);
  length('playlist', 3 + 4 + 3 + 4 + 4, 'audio');
  length('xfade', 2 + 3 - 0.5);
  length('speed', 2);
  length('slow', 8);
  length('overlay', 4);
  for (const id of ['key', 'solid', 'matte', 'luma', 'masked']) {
    length(id, 3);
    size(id, 480, 480);
  }
  for (const id of ['shortbg', 'stencil']) {
    length(id, 4);
    size(id, 640, 360);
    check(`nodes: ${id} keeps foreground audio and fps`, out(id)?.hasAudio && out(id)?.fps === 30, out(id));
  }
  await checkKeyPixels('key: black screen and white subject', state.matte?.outputs, [0, 0, 0, 255, 255, 255]);
  await checkKeyPixels('key: inverted luma', state.luma?.outputs, [255, 255, 255, 0, 0, 0]);
  for (const id of ['solid', 'masked']) {
    await checkKeyPixels(`key: ${id} replaces green with blue and keeps red`, state[id]?.outputs, [0, 0, 255, 255, 0, 0]);
  }
  length('attach', 4);
  length('loop', 3);
  length('still', 1.5);
  length('zoom', 1);
  length('wave', 3);
  length('mix', 4, 'audio');
  length('faster', 2, 'audio');
  length('picked', 1, 'audio');
  for (const id of ['higher', 'boom', 'dull', 'phone', 'wide']) length(id, 3, 'audio');
  const from = state.picked?.outputs?.start;
  check('nodes: a random start leaves the asked part of the track after it', !!from && 'value' in from && Number(from.value) >= 0 && Number(from.value) <= 2, from);
  size('resize', 300, 402);
  size('crop', 320, 324);
  size('rotate', 360, 640);
  check('nodes: a clip without sound gets some in concat', out('concat')?.hasAudio);
  length('shake', 4);
  size('shake', 640, 360);
  check('nodes: a handheld camera keeps the sound', out('shake')?.hasAudio);
  const wild = media(state.wild?.outputs)?.url;
  if (wild) {
    const corners = [];
    for (const at of [0, 1.3, 2.6]) for (const [x, y] of [[1, 1], [318, 1], [1, 238], [318, 238]] as const) corners.push(await pixel(wild, x, y, at));
    check('nodes: a shaking camera never shows past the frame', corners.every((c) => looks(c, [255, 255, 255])), corners);
  } else check('nodes: a shaking camera never shows past the frame', false, 'no video');
  length('burn', 4);
  length('leaked', 5);
  length('bounce', 5);
  const burn = media(state.burn?.outputs)?.url;
  if (burn) {
    const [early, cut] = [await pixel(burn, 160, 120, 1), await pixel(burn, 160, 120, 2)];
    check('transition: a burn flashes over the cut and nowhere else', looks(early, [208, 32, 16]) && looks(cut, [255, 255, 255]), [early, cut]);
  } else check('transition: a burn flashes over the cut and nowhere else', false, 'no video');
  const bounce = media(state.bounce?.outputs)?.url;
  if (bounce) {
    const [early, late] = [await pixel(bounce, 160, 120, 1), await pixel(bounce, 160, 120, 3)];
    check('transition: a bounce goes from one clip to the other', looks(early, [208, 32, 16]) && looks(late, [255, 255, 255]), [early, late]);
  } else check('transition: a bounce goes from one clip to the other', false, 'no video');
  length('optic', 2);
  length('action', 4);
  size('action', 640, 360);
  check('nodes: camera optics keep the sound', out('action')?.hasAudio);
  const glass = media(state.optic?.outputs)?.url;
  if (glass) {
    // Fringes pull the colours apart at the edges; in the middle red has to stay red.
    const [r, g, b] = await pixel(glass, 160, 120);
    check('nodes: a lens does not swap colours', r! > 140 && g! < 100 && b! < 100, [r, g, b]);
  } else check('nodes: a lens does not swap colours', false, 'no video');
  /** The sound of a result as samples, 8000 a second, channels taking turns. */
  const samples = async (id: string, name: string | undefined, channels: number) => {
    const bytes = new Uint8Array(await (await fetch(file(media(state[id]?.outputs, name)!.url!))).arrayBuffer());
    return new Int16Array(await (await fixture('heard.raw', `-i @in -map 0:a:0 -ac ${channels} -ar 8000 -f s16le`, bytes)).arrayBuffer());
  };
  const energy = (pcm: Int16Array, from: number, to: number, step = 1) => {
    let sum = 0;
    for (let i = from; i < Math.min(to, pcm.length); i += step) sum += pcm[i]! ** 2;
    return sum;
  };
  const hit = await samples('whoosh', undefined, 1);
  let loudest = 0;
  for (let i = 0; i < hit.length; i += 80) if (energy(hit, i, i + 160) > energy(hit, loudest, loudest + 160)) loudest = i;
  // Two clips of 3 s with half a second of transition: its middle is at 2.75 s.
  check('sound: a transition gets its sound on the middle', near(loudest / 8000, 2.75, 0.12), loudest / 8000);
  length('whoosh', 5.5);
  length('own', 4.5);
  length('library', 3.24, 'audio');
  const designed = state.designed?.outputs?.sounds;
  check('sound design: a riser, a hit and a click are placed', !!designed && 'value' in designed && Number(designed.value) >= 3, state.designed);
  length('dry', 4, 'audio');
  length('placed', 4, 'audio');
  const sides = await samples('left', 'audio', 2);
  check('sound: a source on the left is louder in the left ear', energy(sides, 0, sides.length, 2) > 4 * energy(sides, 1, sides.length, 2), [energy(sides, 0, sides.length, 2), energy(sides, 1, sides.length, 2)]);
  const [plain, equalized, squashed] = [await samples('tone', 'audio', 1), await samples('eq', 'audio', 1), await samples('squash', 'audio', 1)];
  const whole = (pcm: Int16Array) => energy(pcm, 0, pcm.length);
  check('sound: an equalizer takes away the band that is pulled down', whole(equalized) < 0.1 * whole(plain), [whole(plain), whole(equalized)]);
  check('sound: a compressor holds a loud tone down', whole(squashed) < 0.1 * whole(plain), [whole(plain), whole(squashed)]);
  length('cleaned', 3, 'audio');
  length('clipped', 1.5, 'audio');
  const [hissing, cleaned] = [await samples('hissy', 'audio', 1), await samples('cleaned', 'audio', 1)];
  const [pause, spoken] = [(pcm: Int16Array) => energy(pcm, 0, 7000), (pcm: Int16Array) => energy(pcm, 9000, 15000)];
  check('sound: noise reduction quiets the pause and keeps the tone', pause(cleaned) < 0.1 * pause(hissing) && near(spoken(cleaned) / spoken(hissing), 1, 0.15), [pause(hissing), pause(cleaned), spoken(hissing), spoken(cleaned)]);
  check('nodes: a split video adds up to the whole', near((out('halves', 'part.1')?.duration ?? 0) + (out('halves', 'part.2')?.duration ?? 0), 4, 0.1), [out('halves', 'part.1'), out('halves', 'part.2')]);
  const bytes = (id: string, name?: string) => out(id, name)?.size ?? 0;
  check('compress: the video fits into the asked size', bytes('fit') > 300_000 && bytes('fit') <= 1_000_000 && bytes('noisy') > 3_000_000, [bytes('noisy'), bytes('fit')]);
  check('compress: with a smaller picture for so few bits', out('fit')?.height === 480 && out('fit')?.hasAudio && near(out('fit')?.duration, 8), out('fit'));
  check('compress: by quality keeps the size of the frame', bytes('lighter') < bytes('noisy') / 2 && out('lighter')?.height === 720 && out('lighter')?.videoCodec === 'hevc', out('lighter'));
  check('compress: a video that already fits is left as it is', bytes('fits') === bytes('src'), [bytes('src'), bytes('fits')]);
  const thumb = out('thumb', 'image');
  check('compress: a picture is shrunk to the longest side', Math.max(thumb?.width ?? 0, thumb?.height ?? 0) === 100, thumb);
  check('compress: WebP keeps the size', out('webp', 'image')?.videoCodec === 'webp' && out('webp', 'image')?.width === out('pic', 'image')?.width, out('webp', 'image'));
  for (const [id, codec] of [['mp3', 'mp3'], ['aac', 'aac'], ['opus', 'opus']] as const) {
    check(`compress: ${id} is ${codec} of the same length`, out(id, 'audio')?.audioCodec === codec && near(out(id, 'audio')?.duration, 3), out(id, 'audio'));
  }
  check('nodes: numbers travel through text', state.label?.outputs?.text && 'value' in state.label.outputs.text && state.label.outputs.text.value === '640 px', state.label);
  check('nodes: ProRes and HEVC come with a browser proxy', media(state.prores?.outputs)?.previewUrl && media(state.h265?.outputs)?.previewUrl);
  check('nodes: H.264 needs no proxy', media(state.h264?.outputs) && !media(state.h264?.outputs)?.previewUrl);
  await closeSounds();
}

async function caching(p: Project, clip: File) {
  const asset = await p.upload(clip);
  const graph = (saturation: number, end = 2.5) =>
    build(
      ['src', 'source.video', { asset: asset.id }],
      ['trim', 'video.trim', { start: 0.5, end }, { 'in:video': 'src.video' }],
      ['grade', 'color.grade', { saturation }, { 'in:video': 'trim.video' }],
      ['gif', 'output.gif', {}, { 'in:video': 'grade.video' }],
      ['blur', 'color.blur', {}, { 'in:video': 'trim.video' }],
      ['orphan', 'video.trim', {}],
    );
  const ran = (jobs: JobDTO[]) => jobs.map((job) => job.nodeId).sort().join();
  const salt = 1 + Math.random() / 10;

  await p.save(graph(salt));
  const first = await p.run();
  check('cache: first run renders every ready node, the unfinished one is skipped', ran(first.jobs) === 'blur,gif,grade,trim' && first.status === 'completed', first.jobs);
  check('cache: the unfinished node is reported', first.issues.some((issue) => issue.nodeId === 'orphan'));

  const again = await p.run();
  check('cache: a second run starts no jobs', again.runId === null && again.state.gif?.outputs !== null);

  const edited = await p.save(graph(salt + 0.5));
  check('cache: an edit invalidates only what is below it', edited.trim?.outputs && edited.blur?.outputs && !edited.grade?.outputs && !edited.gif?.outputs);
  const partial = await p.run();
  check('cache: only the edited branch renders again', ran(partial.jobs) === 'gif,grade', ran(partial.jobs));

  const reverted = await p.save(graph(salt));
  check('cache: undoing the edit restores results without a run', reverted.grade?.outputs && reverted.gif?.outputs);

  const forced = await p.run(['trim'], true);
  check('cache: force renders the target again', ran(forced.jobs) === 'trim' && forced.jobs[0]?.status === 'completed', forced.jobs);
  check('cache: identical bytes keep everything below valid', forced.state.gif?.outputs && forced.state.blur?.outputs, forced.state.gif);

  // The same file in another project has the same content hash.
  const other = await Project.create('e2e cache twin');
  try {
    const twin = await other.upload(clip);
    const states = await other.save(build(
      ['x', 'source.video', { asset: twin.id }],
      ['y', 'video.trim', { start: 0.5, end: 2.5 }, { 'in:video': 'x.video' }],
    ));
    check('cache: results are shared between projects', states.y?.status === 'cached', states.y?.status);
  } finally {
    await other.dispose();
  }

  const listed = (await http<ProjectSummaryDTO[]>('GET', '/projects')).find((project) => project.id === p.id);
  check('projects: the list shows a cover and a node count', listed?.thumbUrl && listed.nodeCount === 6, listed);

  const url = media(first.state.trim?.outputs)!.url!;
  const range = await fetch(file(url), { headers: { range: 'bytes=100-199' } });
  check('media: presigned URL answers Range with 206', range.status === 206 && (await range.arrayBuffer()).byteLength === 100, range.status);
  const download = await fetch(`${WEB}/api/cache/${first.state.gif!.inputHash}/image/download?name=${encodeURIComponent('Мой клип')}`);
  check('media: download is an attachment with a readable name', decodeURIComponent(download.headers.get('content-disposition') ?? '').includes('Мой клип.gif'), download.headers.get('content-disposition'));

  const two = await Promise.all([p.save(graph(salt + 0.9)).then(() => p.start()), Bun.sleep(300).then(() => p.start())]);
  await Promise.all(two.flatMap((run) => (run.runId ? [p.finished(run.runId)] : [])));
  const grades = two.flatMap((run) => (run.runId ? p.jobs(run.runId) : [])).filter((job) => job.nodeId === 'grade');
  check('cache: overlapping runs render a hash once', grades.filter((job) => job.status === 'completed').length === 1, grades.map((job) => job.status));
}

async function trouble(p: Project, clip: File) {
  const asset = await p.upload(clip);
  const src: Spec = ['src', 'source.video', { asset: asset.id }];
  const salt = Math.random();

  await p.save(build(
    src,
    ['heavy', 'video.resize', { width: 3840, height: 2160, background: '#0000FF' }, { 'in:video': 'src.video' }],
    ['slow', 'color.blur', { radius: 20 + salt }, { 'in:video': 'heavy.video' }],
    ['after', 'output.gif', {}, { 'in:video': 'slow.video' }],
  ));
  const { runId } = await p.start(['after'], false);
  if (!runId) throw new Error('nothing started');
  const progress = () => p.events.flatMap((e) => (e.type === 'job' && e.job.runId === runId && e.job.nodeId === 'slow' && e.job.status === 'processing' ? [e.job.progress] : []));
  await p.until('real progress', () => progress().some((value) => value > 0 && value < 100));
  check('live: progress only grows', progress().every((value, i, all) => i === 0 || value >= all[i - 1]!), progress());
  const pressed = Date.now();
  await http('DELETE', `/projects/${p.id}/runs`);
  check('cancel: the run closes as canceled', (await p.finished(runId)) === 'canceled');
  check('cancel: it takes effect at once', Date.now() - pressed < 2000, Date.now() - pressed);
  await Bun.sleep(1500);
  const ffmpeg = await Bun.$`docker compose exec -T --index 1 worker sh -c "cat /proc/*/comm; ls /tmp" ; docker compose exec -T --index 2 worker sh -c "ls /tmp"; docker compose exec -T --index 3 worker sh -c "ls /tmp"`.quiet().text();
  check('cancel: no job directory of the cancelled run is left', !p.jobs(runId).some((job) => ffmpeg.includes(job.id)), ffmpeg);

  await p.save(build(
    src,
    ['fade', 'video.fade', { fadeIn: 4, fadeOut: 4 }, { 'in:video': 'src.video' }],
    ['next', 'color.blur', {}, { 'in:video': 'fade.video' }],
    ['ok', 'video.crop', { left: 10 + salt }, { 'in:video': 'src.video' }],
  ));
  const failed = await p.run();
  const by = (id: string) => failed.jobs.find((job) => job.nodeId === id);
  check('errors: the message is written for people', failed.state.fade?.error === 'Сумма фейдов длиннее самого клипа', failed.state.fade);
  check('errors: dependents are dropped, other branches finish', by('next')?.status === 'canceled' && by('ok')?.status === 'completed' && failed.status === 'error', failed.jobs);

  const zero = await p.save(build(['div', 'value.math', { operation: 'divide', a: 1, b: 0 }]));
  check('errors: inline nodes report theirs without a run', zero.div?.error === 'Деление на ноль', zero.div);

  const cycle = build(
    ['a', 'color.blur', {}, { 'in:video': 'b.video' }],
    ['b', 'color.blur', {}, { 'in:video': 'a.video' }],
  );
  await http('PUT', `/projects/${p.id}/graph`, { graph: cycle, viewport: null }, 422);
  check('api: a cyclic graph is refused', true);
  await http('GET', '/projects/not-a-uuid', undefined, 404);
  await http('POST', '/projects', { name: '' }, 400);
  check('api: bad input gets 4xx', true);
}

async function uploads(p: Project, tone: File) {
  const playlist = '#EXTM3U\n#EXT-X-TARGETDURATION:1\n#EXTINF:1,\nfile:///etc/passwd\n#EXT-X-ENDLIST\n';
  const [evil, script, text, sound] = await Promise.all([
    p.upload(new File([playlist], 'movie.mp4')),
    p.upload(new File(["ffconcat version 1.0\nfile '/etc/passwd'\n"], 'list.mp4')),
    p.upload(new File(['hello'], 'notes.txt')),
    p.upload(tone),
  ]);
  check('uploads: an HLS playlist in disguise is refused', evil!.status === 'error', evil);
  check('uploads: an ffconcat script is refused', script!.status === 'error', script);
  check('uploads: a text file is refused', text!.status === 'error', text);
  check('uploads: an mp3 is recognised as audio', sound!.kind === 'audio' && sound!.status === 'ready', sound);

  const states = await p.save(build(['v', 'source.video', { asset: sound!.id }]));
  check('uploads: an audio file cannot pose as video', states.v?.status === 'error', states.v);
  await http('DELETE', `/assets/${sound!.id}`);
  check('uploads: a deleted file is gone', (await http<AssetDTO[]>('GET', `/projects/${p.id}/assets`)).every((a) => a.id !== sound!.id));
}

async function keystore() {
  const accounts = await Promise.all(
    ['A', 'B', 'C'].map((name) => http<KeyAccountDTO>('POST', '/keystore', { provider: 'other', name: `e2e ${name}` }, 201)),
  );
  const [budget, foreign, busy] = accounts as [KeyAccountDTO, KeyAccountDTO, KeyAccountDTO];
  try {
    const secret = (name: string) => `e2e-${name}-${crypto.randomUUID()}`;
    const keys = [secret('one'), secret('two'), secret('three')];
    for (const key of keys) await http('POST', `/keystore/${budget.id}/keys`, { key }, 201);
    await http('POST', `/keystore/${foreign.id}/keys`, { key: secret('foreign') }, 201);
    const listed = await (await fetch(`${WEB}/api/keystore`)).text();
    check('keystore: the API never sends a key back', !keys.some((key) => listed.includes(key)) && listed.includes(keys[0]!.slice(-4)));
    await http('POST', `/keystore/${foreign.id}/keys`, { key: keys[0] }, 409);
    check('keystore: one key cannot be in two budgets', true);
    await http('POST', `/keystore/${budget.id}/keys`, { key: 'short' }, 400);
    for (const name of ['first', 'second']) await http('POST', `/keystore/${busy.id}/keys`, { key: secret(name) }, 201);

    // Rotation runs in a worker, where the nodes will use it. The names of the keys are printed, not the keys.
    const script = `
      import { apiKeys, db, KeyError, sqlClient, withKey } from '@remppeg/infra';
      import { eq } from 'drizzle-orm';
      const id = '${budget.id}', name = (key) => key.split('-')[1];
      const turns = [];
      for (let i = 0; i < 4; i++) turns.push(await withKey(id, async ({ key }) => name(key)));
      const parallel = await Promise.all([1, 2, 3].map(() => withKey(id, async ({ key }) => name(key))));
      const tried = [];
      const answer = await withKey(id, async ({ key }) => {
        tried.push(name(key));
        if (tried.length === 1) throw new KeyError('invalid', 'x');
        if (tried.length === 2) throw new KeyError('rate-limit', 'x', 600);
        return name(key);
      });
      const other = await withKey(id, async () => { throw new Error('not about the key'); }).catch((e) => e.message);
      const after = await withKey(id, async ({ key }) => name(key));
      const empty = await withKey(id, async () => { throw new KeyError('exhausted', 'x'); }).catch((e) => e.name);
      // Another request goes through between the refusal and the search for who rests the shortest.
      let turn = 0;
      const wait = await withKey('${busy.id}', async () => {
        if (turn++ === 0) throw new KeyError('rate-limit', 'x', 2);
        await db.update(apiKeys).set({ restUntil: null }).where(eq(apiKeys.accountId, '${busy.id}'));
        throw new KeyError('exhausted', 'x');
      }).catch((e) => e.retryAt && e.retryAt - Date.now());
      console.log(JSON.stringify({ turns, parallel, tried, answer, other, after, empty, wait }));
      await sqlClient.end();
      process.exit(0);`;
    const run = Bun.spawn(['docker', 'compose', 'exec', '-T', '-w', '/app/apps/worker', 'worker', 'bun', 'run', '-'], { stdin: new Blob([script]), stderr: 'pipe' });
    const output = await new Response(run.stdout).text();
    if ((await run.exited) !== 0) throw new Error(await new Response(run.stderr).text());
    const seen = JSON.parse(output) as Record<'turns' | 'parallel' | 'tried', string[]> & Record<'answer' | 'other' | 'after' | 'empty', string> & { wait: number | null };
    check('keystore: a rate limit is still waited for when another request clears its mark', seen.wait !== null && seen.wait < 5000, seen.wait);
    check('keystore: keys take turns', seen.turns.join() === 'one,two,three,one', seen.turns);
    check('keystore: simultaneous calls get different keys', new Set(seen.parallel).size === 3, seen.parallel);
    check('keystore: a refused key is replaced by the next one', new Set(seen.tried).size === 3 && seen.answer === seen.tried[2], seen);
    check('keystore: other errors do not touch the key', seen.other === 'not about the key' && seen.after === seen.answer, seen);
    check('keystore: an empty budget fails instead of using another one', seen.empty === 'NodeError', seen);
    const states = (await http<KeyAccountDTO[]>('GET', '/keystore')).find(({ id }) => id === budget.id)!.keys.map((key) => key.state).sort();
    check('keystore: the list shows what happened', states.join() === 'invalid,resting,resting', states);
  } finally {
    await Promise.all(accounts.map(({ id }) => http('DELETE', `/keystore/${id}`, undefined, 204)));
  }
}

/** Two proxies with a password inside the api container; every tunnel they open is printed. */
const PROXIES = `
  import net from 'node:net';
  const pipe = (client, host, port, ready) => {
    const target = net.connect(port, host, () => { client.write(ready); client.pipe(target).pipe(client); });
    target.on('error', () => client.destroy());
    client.on('close', () => target.destroy());
  };
  net.createServer((client) => {
    client.on('error', () => {});
    client.once('data', (data) => {
      const text = data.toString();
      if (!text.includes('Basic ' + btoa('user:p@ss'))) return client.end('HTTP/1.1 407 Proxy Authentication Required\\r\\n\\r\\n');
      const [host, port] = text.split(' ')[1].split(':');
      console.log('http ' + host);
      pipe(client, host, Number(port), 'HTTP/1.1 200 OK\\r\\n\\r\\n');
    });
  }).listen(18080, '127.0.0.1');
  net.createServer((client) => {
    client.on('error', () => {});
    client.once('data', () => {
      client.write(Buffer.from([5, 2]));
      client.once('data', (login) => {
        if (login.subarray(2).toString().replace(/[^a-z@]/g, '') !== 'userp@ss') return client.end(Buffer.from([1, 1]));
        client.write(Buffer.from([1, 0]));
        client.once('data', (request) => {
          const host = request.subarray(5, 5 + request[4]).toString();
          console.log('socks5 ' + host);
          pipe(client, host, request.readUInt16BE(5 + request[4]), Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]));
        });
      });
    });
  }).listen(18081, '127.0.0.1', () => console.log('ready'));
  setTimeout(() => process.exit(0), 45_000);`;

async function proxies() {
  const server = Bun.spawn(['docker', 'compose', 'exec', '-T', 'api', 'bun', 'run', '-'], { stdin: new Blob([PROXIES]), stderr: 'inherit' });
  const reader = server.stdout.getReader();
  let log = new TextDecoder().decode((await reader.read()).value);
  void (async () => {
    for (let next = await reader.read(); !next.done; next = await reader.read()) log += new TextDecoder().decode(next.value);
  })();
  check('proxy: the test proxies are up', log.includes('ready'), log);
  const create = (name: string, proxy: string, expected: number) =>
    http<KeyAccountDTO & { error?: string }>('POST', '/keystore', { provider: 'openai', name: `e2e ${name}`, proxy }, expected);
  const made: KeyAccountDTO[] = [];
  try {
    for (const [kind, address] of [['http', 'user:p@ss@127.0.0.1:18080'], ['socks5', 'socks5://user:p%40ss@127.0.0.1:18081']] as const) {
      const account = await create(kind, address, 201);
      made.push(account);
      check(`proxy: ${kind} works and tells where it comes out`, account.proxy?.exit?.ip && account.proxy.error === null, account.proxy);
      check(`proxy: ${kind} is shown without its password`, account.proxy?.address === `${kind}://127.0.0.1:${kind === 'http' ? 18080 : 18081}` && !JSON.stringify(account).includes('ss@'), account.proxy);
      const { keys } = await http<KeyAccountDTO>('POST', `/keystore/${account.id}/keys`, { key: `sk-e2e-${crypto.randomUUID()}` }, 201);
      // The answer itself depends on the country the test runs in.
      check(`proxy: a key is checked through ${kind}`, keys[0] && !keys[0].error?.includes('Прокси') && log.includes(`${kind} api.openai.com`), { keys, log });
    }
    const wrong = await create('wrong', 'socks5://user:nope@127.0.0.1:18081', 422);
    check('proxy: a wrong password is named', wrong.error?.includes('логин или пароль'), wrong);
    const dead = await create('dead', '127.0.0.1:9:user:pass', 422);
    check('proxy: a dead proxy is refused', dead.error === 'Прокси не отвечает', dead);
    await create('nonsense', 'ftp://127.0.0.1', 422);

    server.kill();
    await Bun.$`docker compose exec -T api bun -e ${"for (const p of require('fs').readdirSync('/proc')) { try { if (p != process.pid && /^\\d+$/.test(p) && require('fs').readFileSync('/proc/' + p + '/cmdline', 'utf8') === 'bun\\0run\\0-\\0') process.kill(+p) } catch {} }"}`.quiet();
    const before = log.length;
    const [account] = made;
    const { proxy } = await http<KeyAccountDTO>('POST', `/keystore/${account!.id}/proxy/check`);
    check('proxy: a proxy that went down is reported', proxy?.error === 'Прокси не отвечает' && proxy.exit === null, proxy);
    const { keys } = await http<KeyAccountDTO>('POST', `/keystore/${account!.id}/keys`, { key: `sk-e2e-${crypto.randomUUID()}` }, 201);
    check('proxy: without it nothing goes out directly', keys[1]?.state === 'unchecked' && keys[1].error?.includes('Прокси не отвечает') && log.length === before, keys);
    const direct = await http<KeyAccountDTO>('PUT', `/keystore/${account!.id}/proxy`, { proxy: null });
    check('proxy: it can be turned off', direct.proxy === null);
  } finally {
    server.kill();
    await Promise.all(made.map(({ id }) => http('DELETE', `/keystore/${id}`, undefined, 204)));
  }
}

/** Models of fal.ai, Replicate and Gemini, answered by a stand-in: see models/mock.ts. */
async function models(p: Project, { events }: Mock, picture: File, tone: File) {
  const run = crypto.randomUUID().slice(0, 8);
  const accounts: Record<string, string> = {};
  const account = async (provider: 'fal' | 'replicate' | 'gemini' | 'huggingface', ...names: string[]) => {
    const { id } = await http<KeyAccountDTO>('POST', '/keystore', { provider, name: `e2e models ${provider} ${run}` }, 201);
    accounts[provider] = id;
    for (const name of names) await http('POST', `/keystore/${id}/keys`, { key: `${name}-${crypto.randomUUID()}` }, 201);
  };
  const submits = (text: string) => events.filter((e) => e.event === 'submit' && JSON.stringify(e.input).includes(text));
  try {
    // The key without money is the older one, so it is asked first.
    await Promise.all([account('fal', 'fal-poor', 'fal-rich'), account('replicate', 'rep-only'), account('gemini', 'gem-only'), account('huggingface', 'hf-only')]);

    const found = await http<CatalogModelDTO[]>('GET', '/catalog?provider=fal&query=kling');
    check('models: the catalogue of fal is searched', found.length === 1 && found[0]!.model.includes('kling'), found);
    const official = await http<CatalogModelDTO[]>('GET', '/catalog?provider=replicate&query=');
    check('models: Replicate starts with its official models', official.some((model) => model.model === 'black-forest-labs/flux-schnell'), official);
    await http('POST', '/models', { provider: 'replicate', model: 'nobody/nothing' }, 422);

    const wanted = [
      ['fal', 'fal-ai/kling-video/v2.5-turbo/pro/image-to-video'], ['fal', 'fal-ai/nano-banana/edit'],
      ['fal', 'bytedance/seedance-2.6/text-to-video'], ['fal', 'fal-ai/moondream3-preview/detect'],
      ['fal', 'fal-ai/trellis-2'], ['fal', 'fal-ai/minimax/speech-02-hd'],
      ['replicate', 'black-forest-labs/flux-schnell'], ['replicate', 'nightmareai/real-esrgan'],
      ['replicate', 'openai/whisper'], ['replicate', 'google/nano-banana'],
    ] as const;
    const manifests = await Promise.all(wanted.map(([provider, model]) => http<ModelManifest>('POST', '/models', { provider, model })));
    const listed = await http<ModelManifest[]>('GET', '/models');
    check('models: added ones are remembered', manifests.every(({ type }) => listed.some((model) => model.type === type)));
    const node = (id: string, type: string, params: object, links: Record<string, string> = {}): Spec => {
      const definition = type === 'ai.nano-banana' ? registry.get(type)! : defineModel(manifests.find((model) => model.type === type)!);
      return [id, type, { ...definition.defaults, account: accounts[type.startsWith('ai.') ? 'gemini' : type.split(':')[0]!], ...params }, links];
    };

    const [image, sound] = await Promise.all([p.upload(picture), p.upload(tone)]);
    const pic: Spec = ['pic', 'source.image', { asset: image!.id }];
    const FLUX = 'replicate:black-forest-labs/flux-schnell', EDIT = 'fal:fal-ai/nano-banana/edit';
    const graph = build(
      pic,
      ['tone', 'source.audio', { asset: sound!.id }],
      ['words', 'value.text', { value: `kling ${run}` }],
      node('kling', 'fal:fal-ai/kling-video/v2.5-turbo/pro/image-to-video', {}, { 'in:image_url': 'pic.image', 'param:prompt': 'words.value' }),
      node('edit', EDIT, { prompt: `edit ${run}` }, { 'in:image_urls.1': 'pic.image', 'in:image_urls.2': 'flux.output.1' }),
      node('seedance', 'fal:bytedance/seedance-2.6/text-to-video', { prompt: `seedance ${run}` }),
      node('detect', 'fal:fal-ai/moondream3-preview/detect', { prompt: `detect ${run}` }, { 'in:image_url': 'pic.image' }),
      node('mesh', 'fal:fal-ai/trellis-2', { seed: Math.floor(Math.random() * 1e6) }, { 'in:image_url': 'pic.image' }),
      node('speech', 'fal:fal-ai/minimax/speech-02-hd', { text: `speech ${run}` }),
      node('flux', FLUX, { prompt: `flux ${run}` }),
      node('upscale', 'replicate:nightmareai/real-esrgan', {}, { 'in:image': 'flux.output.1' }),
      node('whisper', 'replicate:openai/whisper', { initial_prompt: `whisper ${run}` }, { 'in:audio': 'tone.audio' }),
      node('banana', 'ai.nano-banana', { prompt: `banana ${run}`, aspectRatio: '16:9' }, { 'in:images.1': 'pic.image' }),
      ['trim', 'video.trim', { start: 0, end: 0.5 }, { 'in:video': 'kling.video' }],
      // The second picture never comes: flux returns one.
      ['missing', 'color.blur', { radius: 3 }, { 'in:video': 'second.video' }],
      ['second', 'adapter.image-to-video', { duration: 1 }, { 'in:image': 'flux.output.2' }],
    );
    await p.save(graph);
    const { state, jobs } = await p.run();
    const kind = (id: string, name: string) => state[id]?.outputs?.[name]?.kind;
    const value = (id: string, name: string) => {
      const artifact = state[id]?.outputs?.[name];
      return artifact && 'value' in artifact ? artifact.value : undefined;
    };
    const failed = jobs.filter((job) => job.status === 'error').map((job) => [job.nodeId, job.error]);
    check('models: video, picture and sound come back as files', kind('kling', 'video') === 'video' && kind('upscale', 'output') === 'image' && kind('speech', 'audio') === 'audio' && kind('seedance', 'video') === 'video', failed);
    check('models: a result goes on into ffmpeg nodes', near(media(state.trim?.outputs)?.info.duration, 0.5), state.trim);
    check('models: a list of results gets an output each', kind('edit', 'images.1') === 'image' && kind('edit', 'images.2') === 'image' && !state.edit?.outputs?.['images.3'], state.edit);
    check('models: text, numbers and data come out as values', value('whisper', 'transcription') === 'hello there' && value('seedance', 'seed') === 7 && String(value('detect', 'objects')).includes('x_min'), [state.whisper, state.detect]);
    check('models: a 3D model comes out as a link', String(value('mesh', 'model_glb')).endsWith('model.glb'), state.mesh);
    check('models: Nano Banana draws', kind('banana', 'image') === 'image' && value('banana', 'text') === 'Here it is', state.banana);
    check('models: a result the model did not return is named', state.second?.error === 'Предыдущая нода не вернула этот результат' && !state.second.outputs, state.second);

    const kling = submits(`kling ${run}`)[0]?.input;
    check('models: a local file is uploaded and sent as a link', String(kling?.image_url).startsWith('https://files.mock/') && kling?.tail_image_url === undefined, kling);
    check('models: several pictures are sent as an array', submits(`edit ${run}`)[0]?.input?.image_urls?.length === 2, submits(`edit ${run}`)[0]?.input);
    check('models: files keep their type and the key stays out of signed links', events.some((e) => e.event === 'upload' && e.type === 'image/png' && e.size === picture.size) && !events.some((e) => e.leaked), events.filter((e) => e.event === 'upload'));
    const banana = events.find((e) => e.provider === 'gemini' && e.input?.[0]?.text?.includes(run));
    check('models: Gemini gets the picture inside the request', banana?.input[1]?.mime === 'image/png' && banana?.format?.aspect_ratio === '16:9', banana);
    check('models: a community model runs by version', events.some((e) => e.event === 'submit' && e.model === 'whisper-version'));
    check('money: a key without money is replaced by the next one', events.some((e) => e.event === 'refused') && events.every((e) => e.provider !== 'fal' || e.event !== 'submit' || e.key === 'fal-rich'));
    check('money: a rate limit is waited out', events.some((e) => e.event === 'limited') && submits(`flux ${run}`).length === 1);
    check('money: nothing is asked twice', ['kling', 'edit', 'seedance', 'detect', 'speech', 'flux', 'whisper', 'banana'].every((name) => submits(`${name} ${run}`).length === 1), events.filter((e) => e.event === 'submit').map((e) => e.model));

    const paid = events.filter((e) => e.event === 'submit').length;
    const again = await p.run(['kling', 'edit', 'banana', 'whisper']);
    check('money: a second run takes everything from the cache', again.runId === null && events.filter((e) => e.event === 'submit').length === paid, again.jobs);

    // One graph for everything that goes wrong.
    await p.save(build(
      pic,
      node('flaky', EDIT, { prompt: `flaky ${run}` }, { 'in:image_urls.1': 'pic.image' }),
      node('forbidden', EDIT, { prompt: `forbidden ${run}` }, { 'in:image_urls.1': 'pic.image' }),
      node('outage', EDIT, { prompt: `outage ${run}` }, { 'in:image_urls.1': 'pic.image' }),
      node('broken', FLUX, { prompt: `forbidden ${run}` }),
      node('shy', 'ai.nano-banana', { prompt: `forbidden ${run}` }),
      node('mismatch', 'replicate:google/nano-banana', { prompt: `mismatch ${run}` }),
      node('unpaid', FLUX, { prompt: 'x', account: null }),
    ));
    const bad = await p.run();
    const error = (id: string) => String(bad.state[id]?.error);
    check('money: a failed download does not buy the result again', bad.state.flaky?.outputs && events.some((e) => e.event === 'flaky') && submits(`flaky ${run}`).length === 1, bad.state.flaky);
    check('models: a refusal is shown in the words of the provider', error('forbidden').includes('content checker') && error('broken').includes('CUDA') && error('shy').includes('cannot draw'), [error('forbidden'), error('broken'), error('shy')]);
    check('money: an unclear answer is not repeated', error('outage').includes('проверьте расходы') && events.filter((e) => e.event === 'outage').length === 1, error('outage'));
    check('money: an unexpected file is not lost', error('mismatch').includes('видео') && error('mismatch').includes('https://files.mock/clip.mp4'), error('mismatch'));
    check('money: without an account nothing starts', bad.issues.some((issue) => issue.nodeId === 'unpaid') && !bad.jobs.some((job) => job.nodeId === 'unpaid'), bad.issues);

    await huggingFace(p, events, pic, run, accounts);
    await apipass(p, events, pic, run);
    await tooken(p, events, pic, run);
    await speech(p, events, tone, run);

    await p.save(build(pic, node('f', EDIT, { prompt: `forever ${run} a` }, { 'in:image_urls.1': 'pic.image' }), node('r', FLUX, { prompt: `forever ${run} b` })));
    const { runId } = await p.start();
    await p.until('both requests', () => submits(`forever ${run}`).length === 2);
    await http('DELETE', `/projects/${p.id}/runs`);
    check('cancel: a run with models closes', (await p.finished(runId!)) === 'canceled');
    const ids = submits(`forever ${run}`).map((e) => e.id);
    await p.until('both cancellations', () => ids.every((id) => events.some((e) => e.event === 'cancel' && e.id === id)));
    check('cancel: the providers are told to stop', true);
  } finally {
    await Promise.all(Object.values(accounts).map((id) => http('DELETE', `/keystore/${id}`, undefined, 204)));
  }
}

/** Hugging Face: one token, and the request goes out in the format of whoever runs the model. */
async function huggingFace(p: Project, events: Mock['events'], pic: Spec, run: string, accounts: Record<string, string>) {
  const found = await http<CatalogModelDTO[]>('GET', '/catalog?provider=huggingface&query=');
  check('hugging face: the catalogue lists only what can be run', found.length === 8 && !found.some((model) => model.model === 'mock/Asleep'), found);
  await http('POST', '/models', { provider: 'huggingface', model: 'mock/Asleep' }, 422);
  await http('POST', '/models', { provider: 'huggingface', model: 'mock/nothing' }, 422);
  const manifests = await Promise.all(found.map(({ model }) => http<ModelManifest>('POST', '/models', { provider: 'huggingface', model })));
  const node = (id: string, model: string, params: object, links: Record<string, string> = {}): Spec => {
    const definition = defineModel(manifests.find((manifest) => manifest.model === model)!);
    return [id, definition.id, { ...definition.defaults, account: accounts.huggingface, ...params }, links];
  };
  // A new volume every time, or the recognised speech would come from the cache.
  const tone: Spec = ['tone', 'audio.volume', { gain: -1 - Math.random() * 5 }, { 'in:audio': 'voice.audio' }];
  await p.save(build(
    pic,
    node('flux', 'black-forest-labs/FLUX.1-dev', { prompt: `hf-flux ${run}`, width: 512, height: 256 }),
    node('wave', 'mock/Wave-Video', { prompt: `hf-wave ${run}` }, { 'in:image': 'pic.image' }),
    node('voice', 'mock/Fal-Voice', { text: `hf-voice ${run}` }),
    node('quick', 'mock/Replicate-Voice', { text: `hf-quick ${run}` }),
    node('slow', 'mock/Replicate-Voice', { text: `hf-slow ${run}` }),
    node('paint', 'mock/Own-Painter', { prompt: `hf-paint ${run}` }),
    tone,
    node('heard', 'openai/whisper-large-v3', {}, { 'in:audio': 'tone.audio' }),
    node('french', 'mock/Translator', { text: `hf-hello ${run}` }),
    node('seen', 'mock/Seeing-LLM', { prompt: `hf-look ${run}`, max_tokens: 50 }, { 'in:image': 'pic.image' }),
  ));
  const { jobs, state } = await p.run();
  const failed = jobs.filter((job) => job.status !== 'completed').map((job) => [job.nodeId, job.error]);
  const value = (id: string, name: string) => {
    const artifact = state[id]?.outputs?.[name];
    return artifact && 'value' in artifact ? artifact.value : undefined;
  };
  const kinds = [['flux', 'image'], ['wave', 'video'], ['voice', 'audio'], ['quick', 'audio'], ['slow', 'audio'], ['paint', 'image']] as const;
  check('hugging face: every provider gives its files back', kinds.every(([id, name]) => state[id]?.outputs?.[name]?.kind === name), failed);
  check('hugging face: text comes from speech, translation and chat', value('heard', 'text') === 'spoken words' && value('french', 'text') === 'bonjour' && value('seen', 'text') === 'I see a test card', [failed, state.heard, state.french, state.seen]);

  const sent = (text: string) => events.filter((e) => e.provider === 'hf' && JSON.stringify(e.input).includes(text));
  const of = (model: string) => events.find((e) => e.provider === 'hf' && e.model === model);
  check('hugging face: fal is preferred and gets its own field names', sent(`hf-flux ${run}`)[0]?.route === 'fal-ai' && sent(`hf-flux ${run}`)[0]?.input.image_size?.width === 512, sent(`hf-flux ${run}`));
  check('hugging face: WaveSpeed gets the picture as base64', /^iVBOR/.test(sent(`hf-wave ${run}`)[0]?.input.image), sent(`hf-wave ${run}`));
  check('hugging face: Replicate is asked to wait, by version', sent(`hf-quick ${run}`)[0]?.input.prefer === 'wait' && sent(`hf-quick ${run}`)[0]?.input.version === '0123abcd', sent(`hf-quick ${run}`));
  check('hugging face: speech is uploaded as it is', of('openai/whisper-large-v3')?.input.type.startsWith('audio/') && of('openai/whisper-large-v3')!.input.size > 1000, of('openai/whisper-large-v3'));
  check('hugging face: chat gets the picture and the settings', sent(`hf-look ${run}`)[0]?.input.max_tokens === 50 && sent(`hf-look ${run}`)[0]?.input.messages[0].content[1].url.startsWith('data:image/png'), sent(`hf-look ${run}`));
  check('money: hugging face is asked once per node', ['flux', 'wave', 'voice', 'quick', 'slow', 'paint', 'hello', 'look'].every((name) => sent(`hf-${name} ${run}`).length === 1) && events.filter((e) => e.provider === 'hf').every((e) => e.key === 'hf-only-'), events.filter((e) => e.provider === 'hf').map((e) => e.model));
}

/** ApiPass: files go to its storage, a model is a task, a language model is a chat. */
async function apipass(p: Project, events: Mock['events'], pic: Spec, run: string) {
  const { id: account } = await http<KeyAccountDTO>('POST', '/keystore', { provider: 'apipass', name: `e2e apipass ${run}` }, 201);
  try {
    // The key without credits is the older one, so it is asked first.
    for (const name of ['api-bad', 'api-poor', 'api-rich']) {
      await http('POST', `/keystore/${account}/keys`, { key: `${name}-${crypto.randomUUID()}` }, 201);
    }
    const keys = (await http<KeyAccountDTO[]>('GET', '/keystore')).find(({ id }) => id === account)!.keys;
    check('apipass: a wrong key is told apart without paying', keys.map((key) => key.state).join() === 'invalid,ok,ok', keys);

    const found = await http<CatalogModelDTO[]>('GET', '/catalog?provider=apipass&query=');
    check('apipass: the catalogue has everything but social networks', found.length === 5 && !found.some((model) => model.model === 'twitter/mock'), found);
    await http('POST', '/models', { provider: 'apipass', model: 'twitter/mock' }, 422);
    await http('POST', '/models', { provider: 'apipass', model: 'mock/nothing' }, 422);
    const manifests = await Promise.all(found.map(({ model }) => http<ModelManifest>('POST', '/models', { provider: 'apipass', model })));
    const node = (id: string, model: string, params: object, links: Record<string, string> = {}): Spec => {
      const definition = defineModel(manifests.find((manifest) => manifest.model === model)!);
      return [id, definition.id, { ...definition.defaults, account, ...params }, links];
    };
    const tone: Spec = ['tone', 'audio.volume', { gain: -1 - Math.random() * 5 }, { 'in:audio': 'song.audio.1' }];
    await p.save(build(
      pic,
      node('paint', 'mock/painter', { prompt: `ap-paint ${run}`, channel: 'official' }, { 'in:image_input.1': 'pic.image' }),
      node('film', 'mock-video', { prompt: `ap-film ${run}`, return_last_frame: true }, { 'in:first_frame_url': 'pic.image' }),
      node('song', 'suno/generate', { prompt: `ap-song ${run}`, extra: '{"vocalGender":"f"}' }),
      tone,
      node('heard', 'mock/transcribe', {}, { 'in:audio_url': 'tone.audio' }),
      node('chat', 'mock-chat', { prompt: `ap-chat ${run}` }, { 'in:image': 'pic.image' }),
    ));
    const { jobs, state } = await p.run();
    const failed = jobs.filter((job) => job.status !== 'completed').map((job) => [job.nodeId, job.error]);
    const value = (id: string, name: string) => {
      const artifact = state[id]?.outputs?.[name];
      return artifact && 'value' in artifact ? artifact.value : undefined;
    };
    const kinds = [['paint', 'image', 'image'], ['film', 'video', 'video'], ['film', 'last_frame', 'image'], ['song', 'audio.1', 'audio'], ['song', 'audio.2', 'audio']] as const;
    check('apipass: tasks give their files back', kinds.every(([id, name, kind]) => state[id]?.outputs?.[name]?.kind === kind), failed);
    check('apipass: text comes from speech and chat, ids from music', value('heard', 'text') === 'words from ApiPass' && value('chat', 'text') === 'ApiPass says hello' && String(value('song', 'data')).includes('song-1') && Boolean(value('song', 'task_id')), [failed, state.heard, state.chat, state.song]);

    const sent = (text: string) => events.filter((e) => e.provider === 'apipass' && e.event === 'submit' && JSON.stringify(e.input).includes(text));
    const stored = (link: unknown) => String(link).startsWith('https://cdn.apipass.dev/remppeg/');
    const paint = sent(`ap-paint ${run}`)[0]?.input;
    check('apipass: a picture goes to their storage and travels as a link', paint?.image_input.length === 1 && stored(paint.image_input[0]) && paint.channel === 'official', paint);
    check('apipass: extra parameters join the input', sent(`ap-song ${run}`)[0]?.input.vocalGender === 'f', sent(`ap-song ${run}`));
    const chat = sent(`ap-chat ${run}`)[0]?.input;
    check('apipass: chat gets the picture as a link and no streaming', stored(chat?.messages[0].content[1].image_url.url) && chat.stream === false, chat);
    check('money: ApiPass moves on to a key with credits and asks once', events.some((e) => e.provider === 'apipass' && e.event === 'refused') && ['paint', 'film', 'song', 'chat'].every((name) => sent(`ap-${name} ${run}`).length === 1) && events.filter((e) => e.provider === 'apipass' && e.event === 'submit').every((e) => e.key === 'api-rich'), events.filter((e) => e.provider === 'apipass').map((e) => [e.event, e.model, e.key]));

    await p.save(build(pic, node('no', 'mock/painter', { prompt: `forbidden ${run}` })));
    const bad = await p.run();
    check('apipass: a failed task is told in its own words', String(bad.state.no?.error).includes('content policy'), bad.state.no);
  } finally {
    await http('DELETE', `/keystore/${account}`, undefined, 204);
  }
}

/** Tooken: a video is a task whose file is given only to its key, a language model is a chat. */
async function tooken(p: Project, events: Mock['events'], pic: Spec, run: string) {
  const { id: account } = await http<KeyAccountDTO>('POST', '/keystore', { provider: 'tooken', name: `e2e tooken ${run}` }, 201);
  try {
    // The key without money is the older one, so it is asked first.
    for (const name of ['tk-bad', 'tk-poor', 'tk-rich']) {
      await http('POST', `/keystore/${account}/keys`, { key: `${name}-${crypto.randomUUID()}` }, 201);
    }
    const keys = (await http<KeyAccountDTO[]>('GET', '/keystore')).find(({ id }) => id === account)!.keys;
    check('tooken: a wrong key is told apart without paying', keys.map((key) => key.state).join() === 'invalid,ok,ok', keys);

    const found = await http<CatalogModelDTO[]>('GET', '/catalog?provider=tooken&query=');
    check('tooken: the catalogue has video and text models, videos first', found.map(({ model }) => model).join() === 'mock-film-720p,mock-talker', found);
    await http('POST', '/models', { provider: 'tooken', model: 'mock-voice' }, 422);
    await http('POST', '/models', { provider: 'tooken', model: 'mock-nothing' }, 422);
    const manifests = await Promise.all(found.map(({ model }) => http<ModelManifest>('POST', '/models', { provider: 'tooken', model })));
    const node = (id: string, model: string, params: object, links: Record<string, string> = {}): Spec => {
      const definition = defineModel(manifests.find((manifest) => manifest.model === model)!);
      return [id, definition.id, { ...definition.defaults, account, ...params }, links];
    };
    await p.save(build(
      pic,
      node('film', 'mock-film-720p', { prompt: `tk-film ${run}`, seconds: '8' }, { 'in:image': 'pic.image' }),
      node('short', 'mock-film-720p', { prompt: `tk-short ${run}`, aspect_ratio: '9:16' }),
      node('chat', 'mock-talker', { prompt: `tk-chat ${run}` }, { 'in:image': 'pic.image' }),
    ));
    const { jobs, state } = await p.run();
    const failed = jobs.filter((job) => job.status !== 'completed').map((job) => [job.nodeId, job.error]);
    const said = state.chat?.outputs?.text;
    check('tooken: videos are downloaded with the key', state.film?.outputs?.video?.kind === 'video' && state.short?.outputs?.video?.kind === 'video', failed);
    check('tooken: a language model answers', said && 'value' in said && said.value === 'Tooken says hello', [failed, state.chat]);

    const sent = (text: string) => events.filter((e) => e.provider === 'tooken' && e.event === 'submit' && JSON.stringify(e.input).includes(text));
    const film = sent(`tk-film ${run}`)[0]?.input;
    check('tooken: a first frame goes as a part of a form', film?.seconds === '8' && film.image?.type === 'image/png' && film.image.size > 100, film);
    const short = sent(`tk-short ${run}`)[0]?.input;
    check('tooken: a video without a picture is asked for in JSON', short?.seconds === 4 && short.aspect_ratio === '9:16' && !('image' in short), short);
    const chat = sent(`tk-chat ${run}`)[0]?.input;
    check('tooken: chat gets the picture inside the request and no streaming', chat?.messages[0].content[1].image_url.url.startsWith('data:image/png') && chat.stream === false, chat);
    check('money: Tooken moves on to a key with money and asks once', events.some((e) => e.provider === 'tooken' && e.event === 'refused') && ['film', 'short', 'chat'].every((name) => sent(`tk-${name} ${run}`).length === 1) && events.filter((e) => e.provider === 'tooken' && e.event === 'submit').every((e) => e.key === 'tk-rich-'), events.filter((e) => e.provider === 'tooken').map((e) => [e.event, e.model, e.key]));

    await p.save(build(pic, node('no', 'mock-film-720p', { prompt: `forbidden ${run}` })));
    const bad = await p.run();
    check('tooken: a failed task is told in its own words', String(bad.state.no?.error).includes('content policy'), bad.state.no);
  } finally {
    await http('DELETE', `/keystore/${account}`, undefined, 204);
  }
}

async function speech(p: Project, events: Mock['events'], tone: File, run: string) {
  const accounts: string[] = [];
  const make = async (provider: string, names: string[]) => {
    const { id } = await http<KeyAccountDTO>('POST', '/keystore', { provider, name: `e2e speech ${names[0]} ${run}` }, 201);
    accounts.push(id);
    for (const name of names) await http('POST', `/keystore/${id}/keys`, { key: `${name}-${crypto.randomUUID()}` }, 201);
    return id;
  };
  try {
    // Transcription and free cloning must not rotate the paid model's keys before it tries fish-poor.
    const paid = await make('fishaudio', ['fish-bad', 'fish-poor', 'fish-rich']);
    const fish = await make('fishaudio', ['fish-only']);
    const gemini = await make('gemini', ['g-good']);
    const keys = (await http<KeyAccountDTO[]>('GET', '/keystore')).find(({ id }) => id === paid)!.keys;
    check('fish audio: a wrong key is told apart without paying', keys.map((key) => key.state).join() === 'invalid,ok,ok', keys);

    const song = await p.upload(tone);
    await p.save(build(
      ['tone', 'source.audio', { asset: song.id }],
      ['heard', 'ai.fish-transcribe', { account: fish }, { 'in:audio': 'tone.audio' }],
      ['turned', 'ai.translate', { account: gemini, to: 'de', style: `run ${run}` }, { 'param:text': 'heard.text' }],
      ['said', 'ai.fish-speech', { account: paid, model: 's3-pro', voice: `voice-${run}` }, { 'param:text': 'turned.text' }],
      ['cloned', 'ai.fish-speech', { account: fish, text: `clone ${run}` }, { 'in:sample': 'tone.audio', 'param:sampleText': 'heard.text' }],
      ['google', 'ai.gemini-speech', { account: gemini, voice: 'Puck', text: `aloud ${run}` }],
    ));
    const { jobs, state } = await p.run();
    const failed = jobs.filter((job) => job.status !== 'completed').map((job) => [job.nodeId, job.error]);
    const value = (id: string, name: string) => {
      const artifact = state[id]?.outputs?.[name];
      return artifact && 'value' in artifact ? artifact.value : undefined;
    };
    check('speech: a recording becomes text, the text is translated', value('heard', 'text') === 'words from Fish Audio' && value('turned', 'text') === 'translated: words from Fish Audio', failed);
    check('speech: Gemini reads a text aloud', state.google?.outputs?.audio?.kind === 'audio' && events.some((e) => e.provider === 'gemini' && JSON.stringify(e.input).includes(`aloud ${run}`)), failed);
    check('speech: both voices come back as audio', ['said', 'cloned'].every((id) => state[id]?.outputs?.audio?.kind === 'audio'), failed);

    const sent = (provider: string) => events.filter((e) => e.provider === provider && e.event === 'submit' && e.model !== undefined);
    const heard = sent('fishaudio').find((e) => e.model === 'transcribe-2-pro');
    check('fish audio: the recording travels as a small file, without marks', heard?.type === 'audio/mp4' && (heard.size ?? 0) > 500 && heard.input.diarize === 'false' && heard.input.tag_audio_events === 'false', heard);
    const said = sent('fishaudio').find((e) => e.model === 's3-pro');
    check('fish audio: the translation is what gets spoken, in the chosen voice', said?.input.text === 'translated: words from Fish Audio' && said.input.reference_id === `voice-${run}`, said);
    const cloned = sent('fishaudio').find((e) => e.model === 's3-pro-free');
    check('fish audio: a voice sample travels as bytes with its words', cloned?.type === 'application/msgpack' && cloned.input.flac === true && cloned.input.words === true, cloned);
    const asked = sent('gemini').find((e) => e.input.system_instruction?.includes(run));
    check('translate: the language and the style are asked for', asked?.input.system_instruction.includes('German') && asked.input.system_instruction.includes(`run ${run}`), asked);
    check('money: speech moves on to a key with credits', events.some((e) => e.provider === 'fishaudio' && e.event === 'refused') && said?.key === 'fish-rich', events.filter((e) => e.provider === 'fishaudio').map((e) => [e.event, e.model, e.key]));
  } finally {
    await Promise.all(accounts.map((id) => http('DELETE', `/keystore/${id}`, undefined, 204)));
  }
}

async function gateway(p: Project, picture: File) {
  const ps = await Bun.$`docker compose ps --format json`.quiet().text();
  const open = ps.trim().split('\n').flatMap((line) => {
    const { Service, Publishers } = JSON.parse(line) as { Service: string; Publishers: { PublishedPort: number }[] | null };
    return (Publishers ?? []).filter((port) => port.PublishedPort > 0).map((port) => `${Service}:${port.PublishedPort}`);
  });
  check('gateway: nothing else publishes a port', open.length === 1 && open[0]!.startsWith('gateway:'), open);

  const asset = await p.upload(picture);
  const url = asset.artifact && 'url' in asset.artifact ? asset.artifact.url! : '';
  const status = async (path: string | URL, init?: RequestInit) => (await fetch(new URL(path, WEB), init)).status;
  const signed = await fetch(file(url));
  check('gateway: a signed link opens the file', signed.status === 200 && (await signed.arrayBuffer()).byteLength === picture.size, signed.status);
  check('gateway: a stored file cannot run scripts', signed.headers.get('content-security-policy')?.startsWith('sandbox;'), signed.headers.get('content-security-policy'));
  const alias = new URL(url, WEB.replace('localhost', '127.0.0.1'));
  check('gateway: the link works at any address of the editor', (await status(alias)) === 200);
  check('gateway: no signature, no file', (await status(file(url).pathname)) === 403);
  check('gateway: a link opens only the file it was signed for', (await status(url.replace(asset.id, crypto.randomUUID()))) === 403);
  check('gateway: the bucket cannot be listed', (await status('/remppeg/')) === 403 && (await status('/remppeg/?list-type=2')) === 403);
  check('gateway: a file cannot be deleted by its link', (await status(url, { method: 'DELETE' })) === 403 && (await status(url)) === 200);
  const admin = await fetch(new URL('/minio/admin/v3/info', WEB));
  check('gateway: MinIO admin has no route', (await admin.text()).includes('<div id="root">'), admin.status);
  const page = await fetch(WEB, { headers: { 'accept-encoding': 'gzip' } });
  const script = /src="(\/assets\/[^"]+\.js)"/.exec(await page.text())?.[1] ?? '';
  const bundle = await fetch(new URL(script, WEB), { headers: { 'accept-encoding': 'gzip' } });
  check('gateway: scripts are compressed', bundle.headers.get('content-encoding') === 'gzip' || bundle.headers.get('vary')?.includes('Accept-Encoding'), Object.fromEntries(bundle.headers));
}

/** A project with doors, called from another project and over HTTP. */
async function calls(p: Project, clip: File, tone: File) {
  const asset = await p.upload(clip);
  const door = { fields: [{ name: 'clip', kind: 'video' }, { name: 'title', kind: 'string' }] };
  const answers = { fields: [{ name: 'result', kind: 'video' }, { name: 'label', kind: 'string' }] };
  const run = crypto.randomUUID().slice(0, 8);
  const inner = build(
    ['in', 'project.input', { ...door, test_clip: asset.id, test_title: `sample ${run}` }],
    ['soft', 'color.blur', { radius: 3 }, { 'in:video': 'in.clip' }],
    ['text', 'composite.text', {}, { 'in:video': 'soft.video', 'param:text': 'in.title' }],
    ['out', 'project.output', answers, { 'in:result': 'text.video', 'in:label': 'in.title' }],
    ['aside', 'color.blur', { radius: 9 }, { 'in:video': 'in.clip' }],
  );
  await p.save(inner);
  const alone = await p.run(['out']);
  check('calls: the project runs by hand on its test values', alone.status === 'completed' && !!media(alone.state.out?.outputs, 'result')
    && !alone.jobs.some((job) => job.nodeId === 'aside'), [alone.status, alone.state.out]);

  const callable = (await http<{ projectId: string; inputs: unknown[] }[]>('GET', '/callables')).find((c) => c.projectId === p.id);
  check('calls: a project with doors is offered to others', callable?.inputs.length === 2, callable);

  const outer = await Project.create('e2e caller');
  try {
    const own = await outer.upload(clip);
    const folders = [{ id: 'f', name: 'Source', collapsed: true, nodes: ['video'] }];
    await outer.save({
      ...build(
        ['video', 'source.video', { asset: own.id }],
        ['called', `project:${p.id}`, { title: `nested ${run}` }, { 'in:clip': 'video.video' }],
        ['after', 'color.blur', { radius: 2 }, { 'in:video': 'called.result' }],
      ),
      folders,
    });
    const stored = await http<ProjectDTO>('GET', `/projects/${outer.id}`);
    // Postgres keeps the keys of JSON in an order of its own.
    check('folders: the graph keeps them', Bun.deepEquals(stored.graph.folders, folders), stored.graph.folders);
    const nested = await outer.run();
    const label = nested.state.called?.outputs?.label;
    check('calls: a project is a node of another one', nested.status === 'completed' && !!media(nested.state.after?.outputs)
      && label?.kind === 'string' && label.value === `nested ${run}`, [nested.status, nested.state]);
    check('calls: its nodes render under the node that calls it', nested.jobs.some((job) => job.nodeId === 'called/text')
      && Object.keys(nested.state).sort().join() === 'after,called,video', [nested.jobs.map((job) => job.nodeId), Object.keys(nested.state)]);
    check('calls: the input of the called project is left alone', !nested.jobs.some((job) => job.nodeId.endsWith('aside')));
    const download = await fetch(file(`/api/cache/${nested.state.called?.inputHash}/result/download`), { redirect: 'manual' });
    check('calls: the result of the call can be downloaded', download.status === 302, download.status);

    await outer.save(build(['lost', `project:${crypto.randomUUID()}`]));
    const lost = await outer.run();
    check('calls: a deleted project is reported on its node', lost.issues.some((i) => i.nodeId === 'lost' && i.message.includes('удалён')), lost.issues);
  } finally {
    await outer.dispose();
  }

  interface Answer { status: string; runId: string | null; statusUrl: string | null; outputs?: Record<string, { kind: string; url?: string; value?: unknown }>; error?: string }
  const call = async (body: FormData | string, query = '') => {
    const response = await fetch(`${WEB}/api/projects/${p.id}/call${query}`, {
      method: 'POST', body, ...(typeof body === 'string' ? { headers: { 'content-type': 'application/json' } } : {}),
    });
    return { code: response.status, answer: (await response.json()) as Answer };
  };

  const form = new FormData();
  form.set('clip', clip);
  form.set('title', `http ${run}`);
  const sent = await call(form);
  const result = sent.answer.outputs?.result?.url;
  const video = result ? await fetch(result) : null;
  check('calls: files and values go in over HTTP, results come back', sent.code === 200 && video?.ok
    && (video?.headers.get('content-type') ?? '').startsWith('video/') && sent.answer.outputs?.label?.value === `http ${run}`, sent);

  const json = JSON.stringify({ clip: asset.id, title: `later ${run}` });
  const queued = await call(json, '?wait=0');
  let state = queued.answer;
  for (let i = 0; i < 600 && state.status === 'running'; i++) {
    await Bun.sleep(300);
    state = (await (await fetch(state.statusUrl!)).json()) as Answer;
  }
  check('calls: a caller that does not wait is given where to ask', queued.code === 202 && state.status === 'completed' && !!state.outputs?.result, [queued, state]);
  const again = await call(json);
  check('calls: the same call again comes from the cache', again.code === 200 && again.answer.runId === null && !!again.answer.outputs?.result, again);

  const wrong = await call(JSON.stringify({ clop: 1 }));
  const mistyped = new FormData();
  mistyped.set('clip', tone);
  const refused = await call(mistyped);
  check('calls: a wrong request is explained', wrong.code === 400 && /clop/.test((wrong.answer as { error?: string }).error ?? '')
    && refused.code === 400 && /video/.test(refused.answer.error ?? ''), [wrong, refused]);

  const after = await p.state();
  check('calls: calling leaves the canvas of the project as it was', !!after.out?.outputs && Object.keys(after).length === 5, after);
}

/* ── Run ─────────────────────────────────────────────────────────────────── */

for (const definition of registry.all) targetPorts(definition);
/** A draft render: the whole graph runs, and no provider hears of it. */
async function drafts(p: Project, { events }: Mock, picture: File, tone: File) {
  const run = crypto.randomUUID().slice(0, 8);
  const asked = () => events.filter((e) => e.event === 'submit' && JSON.stringify(e.input).includes(run)).length;
  let account: string | undefined;
  try {
    const [i2v, t2v] = await Promise.all(
      ['fal-ai/kling-video/v2.5-turbo/pro/image-to-video', 'bytedance/seedance-2.6/text-to-video'].map((model) =>
        http<ModelManifest>('POST', '/models', { provider: 'fal', model })),
    );
    const [image, sound] = await Promise.all([p.upload(picture), p.upload(tone)]);
    const model = (id: string, manifest: ModelManifest, params: object, links: Record<string, string> = {}): Spec =>
      [id, manifest.type, { ...defineModel(manifest).defaults, ...params }, links];
    const banana = (account: string | null): Spec => ['banana', 'ai.nano-banana', { prompt: `banana ${run}`, account }, { 'in:images.1': 'pic.image' }];
    const graph = (paying: string | null) => build(
      ['pic', 'source.image', { asset: image!.id }],
      ['tone', 'source.audio', { asset: sound!.id }],
      banana(paying),
      ['draw', 'ai.nano-banana', { prompt: `draw ${run}` }],
      ['words', 'ai.translate', { text: `слова ${run}` }],
      ['voice', 'ai.gemini-speech', {}, { 'param:text': 'words.text' }],
      ['heard', 'ai.fish-transcribe', {}, { 'in:audio': 'tone.audio' }],
      ['lines', 'value.text', { value: `Раз ${run}. Два. Три. Четыре.` }],
      ['parts', 'ai.topic-splitter', { topics: 2 }, { 'in:text': 'lines.value' }],
      model('moving', i2v!, { prompt: `moving ${run}` }, { 'in:image_url': 'pic.image' }),
      model('film', t2v!, { prompt: `film ${run}` }),
      ['after', 'video.fade', {}, { 'in:video': 'moving.video' }],
    );
    await p.save(graph(null));

    const refused = await p.start(['voice']);
    check('draft: a real render still wants an account', refused.runId === null && refused.issues.some((issue) => issue.message.includes('аккаунт')), refused.issues);

    const first = await p.run([], false, true);
    const failed = first.jobs.filter((job) => job.status === 'error').map((job) => [job.nodeId, job.error]);
    const out = (id: string, name: string) => first.state[id]?.outputs?.[name];
    const said = (id: string, name: string) => {
      const artifact = out(id, name);
      return artifact && 'value' in artifact ? String(artifact.value) : '';
    };
    check('draft: the whole graph renders without a single account', first.status === 'completed' && first.issues.length === 0 && failed.length === 0, [first.issues, failed]);
    check('draft: no provider is asked', asked() === 0, events.filter((e) => e.event === 'submit' && JSON.stringify(e.input).includes(run)));
    check('draft: pictures, video and speech come out as files', out('banana', 'image')?.kind === 'image' && out('draw', 'image')?.kind === 'image'
      && near(media(first.state.film?.outputs)?.info.duration, 5, 0.3) && !!media(first.state.moving?.outputs)?.info.hasAudio
      && (media(first.state.voice?.outputs, 'audio')?.info.duration ?? 0) > 1, first.state);
    check('draft: text says what it is', said('words', 'text') === `DRAFT RENDER: слова ${run}` && said('heard', 'text').length > 0
      && said('parts', 'topic.1').startsWith(`Раз ${run}`) && said('parts', 'topic.2').includes('Четыре'), first.state);
    check('draft: it is marked on what paid nodes made and on what follows from it', ['banana', 'words', 'voice', 'moving', 'after', 'parts'].every((id) => first.state[id]?.draft)
      && !first.state.pic?.draft && !first.state.lines?.draft, first.state);
    const again = await p.run([], false, true);
    check('draft: a draft is cached like any render', again.runId === null, again.jobs);

    account = (await http<KeyAccountDTO>('POST', '/keystore', { provider: 'gemini', name: `e2e draft ${run}` }, 201)).id;
    await http('POST', `/keystore/${account}/keys`, { key: `gem-only-${crypto.randomUUID()}` }, 201);
    await p.save(graph(account));
    const before = (await p.state()).banana;
    const real = await p.run(['banana']);
    check('draft: a real render takes no draft for a result', before?.draft === true && real.status === 'completed' && asked() === 1 && !real.state.banana?.draft, [before, real.state.banana]);
    const last = await p.run([], false, true);
    check('draft: a real result that is there is used instead of a stand-in', !last.state.banana?.draft && asked() === 1, last.state.banana);
  } finally {
    if (account) await http('DELETE', `/keystore/${account}`);
  }
}

const started = Date.now();
const system = await http<SystemDTO>('GET', '/system');
check('system: several workers listen to one queue', system.workers >= 2, system);

const pitch = 200 + Math.random() * 100;
// Before the scenarios: with a stand-in in place, every key is checked by it.
const mock = await startMock();
if (!mock) console.log('  skip models: the stack is not started with PROVIDERS_URL=http://api:18090');
const [clip, silent, tone, picture] = await Promise.all([
  fixture('clip.mp4', `-f lavfi -i "testsrc2=s=640x360:r=30:d=4,${mark}" -f lavfi -i sine=${pitch}:d=4 -c:v libx264 -preset veryfast -pix_fmt yuv420p -c:a aac -shortest`),
  fixture('silent.mkv', `-f lavfi -i "color=0x00B140:s=480x480:r=25:d=3,drawbox=x=100:y=100:w=200:h=200:color=red:t=fill,${mark}" -c:v libx264 -preset veryfast -pix_fmt yuv420p`),
  fixture('tone.mp3', `-f lavfi -i sine=${pitch}:d=3 -c:a libmp3lame`),
  fixture('picture.png', `-f lavfi -i "testsrc=s=801x451,${mark}" -frames:v 1`),
]);

const scenario = async (name: string, body: (project: Project) => Promise<void>) => {
  const project = await Project.create(`e2e ${name}`);
  try {
    await body(project);
  } catch (error) {
    check(`${name}: ${error instanceof Error ? error.message : error}`, false);
  } finally {
    await project.dispose();
  }
};
await Promise.all([
  scenario('nodes', (p) => everyNode(p, clip!, silent!, tone!, picture!)),
  scenario('cache', (p) => caching(p, clip!)),
  scenario('trouble', (p) => trouble(p, clip!)),
  scenario('uploads', (p) => uploads(p, tone!)),
  scenario('gateway', (p) => gateway(p, picture!)),
  scenario('keystore', () => keystore()),
  scenario('proxy', () => proxies()),
  scenario('remotion', (p) => remotion(p)),
  scenario('vision', (p) => visionAndReels(p)),
  scenario('editing', (p) => editing(p, mock)),
  scenario('viral', (p) => viral(p, mock)),
  scenario('text', (p) => wording(p)),
  scenario('calls', (p) => calls(p, clip!, tone!)),
  scenario('mcp', (p) => agent(p, clip!)),
  scenario('character', (p) => characters(p, mock, picture!)),
  scenario('mcp actor', (p) => agentActor(p, picture!)),
  ...(mock ? [
    scenario('models', (p) => models(p, mock, picture!, tone!)), scenario('split', (p) => splitting(p, mock)),
    scenario('draft', (p) => drafts(p, mock, picture!, tone!)),
  ] : []),
]);
// Alone, after the rest: it asks every service, and the others count what each service was asked.
if (mock) await scenario('topics', (p) => topicSplitting(p, mock));
// Alone as well: it changes where every new file goes.
await scenario('disks', (p) => disks(p));
await mock?.stop();

console.log(`\n${failures === 0 ? 'All checks passed' : `${failures} checks FAILED`} in ${((Date.now() - started) / 1000).toFixed(1)}s`);
process.exit(failures === 0 ? 0 : 1);
