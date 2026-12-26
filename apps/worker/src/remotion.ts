/** Talks to the renderer service, which runs uploaded Remotion projects away from the secrets. */
import { rm } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { archiveKey, env, setProjectUpload, saveNode, storage, uploadKey } from '@remppeg/infra';
import { NodeError, type ProjectRender } from '@remppeg/node-sdk';
import { readProject } from '@remppeg/nodes';
import { hashFile } from './artifacts.ts';

interface Prepared {
  manifest: unknown;
  compositions: { id: string }[];
}

async function renderer(path: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`${env.RENDERER_URL}${path}`, {
    ...init,
    headers: { 'x-remppeg': 'render', ...init.headers },
    // Installing and bundling a project takes minutes without a byte coming back.
    ...({ timeout: false } as object),
  });
}

const failure = async (response: Response) =>
  ((await response.json().catch(() => null)) as { error?: string } | null)?.error ?? `ответ ${response.status}`;

async function ok(response: Response): Promise<Response> {
  if (response.ok) return response;
  // 422 is about the project itself; anything else may pass on another attempt.
  if (response.status === 422) throw new NodeError(await failure(response));
  throw new Error(`Рендер Remotion: ${await failure(response)}`);
}

/** What the renderer knows about an archive, handing it over first if it does not. */
async function ensureProject(sha: string, path: () => Promise<string>, signal: AbortSignal): Promise<Prepared> {
  const known = await renderer(`/projects/${sha}`, { signal });
  if (known.ok) return (await known.json()) as Prepared;
  if (known.status !== 404) await ok(known);
  const response = await renderer(`/projects/${sha}`, { method: 'PUT', body: Bun.file(await path()), signal });
  return (await (await ok(response)).json()) as Prepared;
}

/** An upload becomes a node: built by the renderer, described by its remppeg.json. */
export async function prepareProject(id: string, signal: AbortSignal): Promise<void> {
  const path = `/tmp/project-${id}.zip`;
  try {
    await storage.download(uploadKey(id), path);
    const sha = await hashFile(path);
    const { manifest, compositions } = await ensureProject(sha, async () => path, signal);
    const node = readProject(manifest, sha, compositions.map((composition) => composition.id));
    if (typeof node === 'string') throw new NodeError(node);
    await storage.upload(path, archiveKey(sha), 'application/zip');
    await saveNode(node);
    await setProjectUpload(id, { state: 'ready', type: node.type });
  } catch (error) {
    console.error(`project upload ${id}`, error);
    const message = error instanceof NodeError ? error.message : 'Не удалось подготовить проект, попробуйте загрузить ещё раз';
    await setProjectUpload(id, { state: 'error', error: message });
  } finally {
    await rm(path, { force: true });
    await storage.removePrefix(uploadKey(id)).catch(() => {});
  }
}

interface Options {
  signal: AbortSignal;
  tempFile(extension: string): string;
  report(percent: number): void;
}

export async function renderProject(render: ProjectRender, { signal, tempFile, report }: Options): Promise<Record<string, string>> {
  await ensureProject(render.archive, async () => {
    const path = tempFile('.zip');
    if (!(await storage.exists(archiveKey(render.archive)))) {
      throw new NodeError('Архив проекта Remotion удалён: загрузите проект заново');
    }
    await storage.download(archiveKey(render.archive), path);
    return path;
  }, signal);

  const { id } = (await (await ok(await renderer('/jobs', { method: 'POST', signal }))).json()) as { id: string };
  try {
    const media: Record<string, unknown> = {};
    for (const [name, file] of Object.entries(render.media)) {
      const filename = `${name}${file.path.slice(file.path.lastIndexOf('.'))}`;
      await ok(await renderer(`/jobs/${id}/files/${filename}`, { method: 'PUT', body: Bun.file(file.path), signal }));
      const { width, height, fps, duration } = file.info;
      media[name] = { file: filename, info: { width, height, fps, durationInSeconds: duration } };
    }
    const spec = { project: render.archive, outputs: render.outputs, props: render.props, size: render.size, media };
    await ok(await renderer(`/jobs/${id}/start`, { method: 'POST', body: JSON.stringify(spec), signal }));

    for (;;) {
      await sleep(1000, undefined, { signal });
      const job = (await (await ok(await renderer(`/jobs/${id}`, { signal }))).json()) as {
        state: string; progress: number; error: string | null;
      };
      if (job.state === 'error') throw new NodeError(`Remotion не отрендерил:\n${job.error}`);
      report(job.progress * 0.95);
      if (job.state === 'done') break;
    }

    const paths: Record<string, string> = {};
    for (const { name } of render.outputs) {
      const response = await ok(await renderer(`/jobs/${id}/outputs/${name}`, { signal }));
      const file = response.headers.get('x-file') ?? '';
      const path = tempFile(file.slice(file.lastIndexOf('.')));
      await Bun.write(path, response);
      paths[name] = path;
    }
    return paths;
  } finally {
    // Also stops a render that nobody waits for any more.
    await renderer(`/jobs/${id}`, { method: 'DELETE', signal: AbortSignal.timeout(10_000) }).catch(() => {});
  }
}
