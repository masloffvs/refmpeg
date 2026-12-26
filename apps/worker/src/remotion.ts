/** Talks to the renderer service, which runs uploaded Remotion projects away from the secrets. */
import { rm } from 'node:fs/promises';
import { archiveKey, env, setProjectUpload, saveNode, storage, uploadKey } from '@remppeg/infra';
import { NodeError, type ProjectRender } from '@remppeg/node-sdk';
import { readProject } from '@remppeg/nodes';
import { hashFile } from './artifacts.ts';
import { call, ok, runJob, type Service } from './service.ts';

interface Prepared {
  manifest: unknown;
  compositions: { id: string }[];
}

const RENDERER: Service = { url: env.RENDERER_URL, key: 'render', label: 'Remotion' };
const renderer = (path: string, init?: RequestInit) => call(RENDERER, path, init);
const checked = (response: Response) => ok(RENDERER, response);

/** What the renderer knows about an archive, handing it over first if it does not. */
async function ensureProject(sha: string, path: () => Promise<string>, signal: AbortSignal): Promise<Prepared> {
  const known = await renderer(`/projects/${sha}`, { signal });
  if (known.ok) return (await known.json()) as Prepared;
  if (known.status !== 404) await checked(known);
  const response = await renderer(`/projects/${sha}`, { method: 'PUT', body: Bun.file(await path()), signal });
  return (await (await checked(response)).json()) as Prepared;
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

  const uploads: Record<string, string> = {};
  const media: Record<string, unknown> = {};
  for (const [name, file] of Object.entries(render.media)) {
    const filename = `${name}${file.path.slice(file.path.lastIndexOf('.'))}`;
    uploads[filename] = file.path;
    const { width, height, fps, duration } = file.info;
    media[name] = { file: filename, info: { width, height, fps, durationInSeconds: duration } };
  }
  const spec = { project: render.archive, outputs: render.outputs, props: render.props, size: render.size, media };
  return runJob(RENDERER, { uploads, spec, signal, tempFile, report });
}
