/**
 * A project called over HTTP: the fields of its Input Request come in the request, the fields of
 * its Output Response go back. To the planner it is one more graph with a single call node, so
 * a call renders, caches and fails exactly like the same project called from another one.
 */
import { db, jobs, mediaAssets, publishAsset, queue, runs, storage, type Outputs } from '@remppeg/infra';
import { isMediaArtifact, type Field, type Graph } from '@remppeg/node-sdk';
import { CALL_PREFIX, callableOf, type Callable } from '@remppeg/nodes';
import { MAX_CALL_BYTES, type CallResultDTO, type CallValueDTO } from '@remppeg/protocol';
import { and, eq } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';
import { startRun } from './planner.ts';

/** Never an id of a node on the canvas, so the editor of the project is not disturbed. */
const CALL = '@call';
const POLL = 500;
const INGEST_TIMEOUT = 2 * 60_000;
export const MAX_WAIT = 240;

const bad = (message: string, status: 400 | 413 | 422 = 400) => new HTTPException(status, { message });

export function doorsOf(project: { id: string; name: string; graphJson: Graph }): Callable {
  const callable = callableOf(project.id, { name: project.name, graph: project.graphJson });
  if (!callable || callable.outputs.length === 0) {
    throw bad('В проекте нет ноды Output Response с полями: отвечать нечем', 422);
  }
  return callable;
}

/** What the request carries: form fields and files, or a JSON object. */
async function readArguments(request: Request): Promise<Record<string, unknown>> {
  if (Number(request.headers.get('content-length') ?? 0) > MAX_CALL_BYTES) {
    throw bad('Запрос больше 512 МБ: большие файлы загружайте в медиатеку проекта и передавайте их id', 413);
  }
  const type = request.headers.get('content-type') ?? '';
  if (type.startsWith('multipart/form-data') || type.startsWith('application/x-www-form-urlencoded')) {
    const form = await request.formData().catch(() => {
      throw bad('Форму не удалось разобрать');
    });
    return Object.fromEntries(form as unknown as Iterable<[string, unknown]>);
  }
  const text = await request.text();
  if (!text.trim()) return {};
  const parsed = z.record(z.string(), z.unknown()).safeParse((() => {
    try {
      return JSON.parse(text);
    } catch {
      return null;
    }
  })());
  if (!parsed.success) throw bad('Нужен JSON-объект или multipart/form-data');
  return parsed.data;
}

/** A file of the request becomes a file of the project, probed like any other upload. */
async function ingest(projectId: string, file: File): Promise<string> {
  const id = crypto.randomUUID();
  const extension = /\.([a-z0-9]{1,8})$/i.exec(file.name)?.[1]?.toLowerCase() ?? 'bin';
  const s3Key = `projects/${projectId}/assets/${id}/source.${extension}`;
  await storage.put(s3Key, file);
  const [row] = await db
    .insert(mediaAssets)
    .values({ id, projectId, name: `HTTP: ${file.name || 'файл'}`.slice(0, 255), size: file.size, s3Key, status: 'processing' })
    .returning();
  await queue.add('asset.ingest', { assetId: id }, { jobId: `asset-${id}` });
  await publishAsset(row!);
  return id;
}

async function readyAsset(projectId: string, id: string, field: Field): Promise<void> {
  const until = Date.now() + INGEST_TIMEOUT;
  for (;;) {
    const [row] = await db.select().from(mediaAssets).where(and(eq(mediaAssets.id, id), eq(mediaAssets.projectId, projectId)));
    if (!row) throw bad(`«${field.name}»: в медиатеке проекта нет файла ${id}`);
    if (row.status === 'ready') {
      if (row.metadataJson?.kind === field.kind) return;
      throw bad(`«${field.name}»: нужен файл типа ${field.kind}, а пришёл ${row.metadataJson?.kind ?? 'неизвестный'}`);
    }
    if (row.status === 'error') throw bad(`«${field.name}»: файл не удалось прочитать`, 422);
    if (Date.now() > until) throw bad(`«${field.name}»: файл слишком долго разбирается`, 422);
    await Bun.sleep(POLL);
  }
}

/** The graph of one call: the project as a node, with the files of the request linked to it. */
async function callGraph(projectId: string, callable: Callable, given: Record<string, unknown>): Promise<Graph> {
  const unknown = Object.keys(given).filter((key) => !callable.inputs.some((field) => field.name === key));
  if (unknown.length > 0) {
    const known = callable.inputs.map((field) => field.name).join(', ') || 'ни одного';
    throw bad(`Нет такого поля: ${unknown.join(', ')}. Поля проекта: ${known}`);
  }
  const params: Record<string, unknown> = {};
  const graph: Graph = { version: 1, nodes: [], edges: [] };
  // Everything is checked before the first file is stored.
  const files: { field: Field; value: File | string }[] = [];
  for (const field of callable.inputs) {
    const value = given[field.name];
    if (value === undefined || value === null || value === '') continue;
    if (field.kind === 'string') {
      if (typeof value !== 'string') throw bad(`«${field.name}»: нужна строка`);
      params[field.name] = value;
    } else if (field.kind === 'number') {
      const number = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
      if (!Number.isFinite(number)) throw bad(`«${field.name}»: нужно число`);
      params[field.name] = number;
    } else if (value instanceof File) {
      if (value.size === 0) throw bad(`«${field.name}»: файл пустой`);
      files.push({ field, value });
    } else {
      const id = typeof value === 'object' ? (value as { asset?: unknown }).asset : value;
      if (!z.uuid().safeParse(id).success) throw bad(`«${field.name}»: нужен файл или id файла из медиатеки`);
      files.push({ field, value: id as string });
    }
  }
  for (const { field, value } of files) {
    const asset = value instanceof File ? await ingest(projectId, value) : value;
    await readyAsset(projectId, asset, field);
    const id = `${CALL}-${field.name}`;
    graph.nodes.push({ id, type: `source.${field.kind}`, position: { x: 0, y: 0 }, params: { asset } });
    graph.edges.push({ id, source: id, sourceHandle: `out:${field.kind}`, target: CALL, targetHandle: `in:${field.name}` });
  }
  graph.nodes.push({ id: CALL, type: `${CALL_PREFIX}${projectId}`, position: { x: 0, y: 0 }, params });
  return graph;
}

function answer(origin: string, outputs: Outputs): Record<string, CallValueDTO> {
  return Object.fromEntries(
    // A project has no fields for characters, so there are none among its results.
    Object.entries(outputs).flatMap(([name, artifact]) => artifact.kind === 'character' ? [] : [[
      name,
      isMediaArtifact(artifact)
        ? { kind: artifact.kind, url: `${origin}${storage.url(artifact.s3Key)}`, mimeType: artifact.mimeType, info: artifact.info }
        : { kind: artifact.kind, value: artifact.value },
    ]]),
  );
}

export async function callStatus(projectId: string, runId: string, origin: string): Promise<CallResultDTO> {
  const [run] = await db.select().from(runs).where(and(eq(runs.id, runId), eq(runs.projectId, projectId)));
  const rows = run ? await db.select().from(jobs).where(eq(jobs.runId, runId)) : [];
  const output = rows.find((row) => row.nodeId === CALL);
  if (!run || !output) throw new HTTPException(404, { message: 'Такого вызова нет' });
  const base = { runId, statusUrl: `${origin}/api/projects/${projectId}/call/${runId}` };
  if (run.status === 'completed' && output.outputsJson) {
    return { ...base, status: 'completed', outputs: answer(origin, output.outputsJson) };
  }
  if (run.status === 'running') return { ...base, status: 'running' };
  if (run.status === 'canceled') return { ...base, status: 'canceled' };
  const failed = rows.find((row) => row.status === 'error');
  return { ...base, status: 'error', error: failed?.errorMessage ?? 'Рендер не удался' };
}

export async function callProject(
  project: { id: string; name: string; graphJson: Graph },
  request: Request,
  { origin, wait }: { origin: string; wait: number },
): Promise<CallResultDTO> {
  const callable = doorsOf(project);
  const graph = await callGraph(project.id, callable, await readArguments(request));
  const result = await startRun(project.id, graph, { targets: [CALL], force: false });
  const problems = result.issues.map((issue) => issue.message);
  if (problems.length > 0) throw bad([...new Set(problems)].join('; '), 422);

  // Only without a run does the state belong to this call for sure: calls share their node ids.
  const state = result.nodes[CALL];
  if (!result.runId) {
    if (!state?.outputs) throw bad(state?.error ?? 'Проект ничего не вернул', 422);
    return { runId: null, statusUrl: null, status: 'completed', outputs: answer(origin, state.outputs) };
  }
  const until = Date.now() + wait * 1000;
  for (;;) {
    const current = await callStatus(project.id, result.runId, origin);
    if (current.status !== 'running' || Date.now() >= until) return current;
    await Bun.sleep(POLL);
  }
}
