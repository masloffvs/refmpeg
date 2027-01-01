import {
  activateLicense, addKey, addModel, apiKeys, cancelRuns, deactivateLicense, licenseStatus, db, findCached, GPU_WORKER, jobs, keyAccounts, listKeyAccounts, listModels, mediaAssets,
  NO_PROXY, projects, getProjectUpload, MAX_PROJECT_BYTES, setProjectUpload, uploadKey, queue, redis, UPDATE_KEY, refreshKey, refreshProxy, remoteQueue, sealProxy, searchModels, storage, toAssetDTO, toJobDTO, type ProjectRow, type SuperProjectRow,
} from '@remppeg/infra';
import { isMediaArtifact, NodeError } from '@remppeg/node-sdk';
import { callableOf } from '@remppeg/nodes';
import {
  activateLicenseSchema, addKeySchema, addModelSchema, createAssetSchema, createKeyAccountSchema, createProjectSchema, decideReviewSchema, moveProjectSchema, projectRoleSchema, superProjectSchema,
  renameKeyAccountSchema, renameProjectSchema, createProjectUploadSchema, saveGraphSchema, searchCatalogSchema, setProxySchema, startRunSchema, type ProjectDTO, type ProjectSummaryDTO, type SuperProjectDTO, type SystemDTO, type UpdateDTO,
} from '@remppeg/protocol';
import { and, desc, eq, sql } from 'drizzle-orm';
import { Hono, type Context } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';
import { callProject, callStatus, doorsOf, MAX_WAIT } from './call.ts';
import { dc0Routes } from './dc0-routes.ts';
import { characterRoutes } from './characters.ts';
import { library } from './library-routes.ts';
import { mcp } from './mcp/http.ts';
import { graphStates, startRun } from './planner.ts';
import { activeRenders } from './renders.ts';
import { decideReview, deleteReview, listReviews } from './reviews.ts';
import {
  assetPrefix, completeUpload, createProject, createSuperProject, deleteProject, deleteSuperProject, listSuperProjects,
  moveProjects, Refusal, renameSuperProject, reserveUpload, setProjectRole, writeGraph,
} from './store.ts';
import { signAsset, signJob, signStates } from './urls.ts';

const notFound = (what: string) => new HTTPException(404, { message: `${what} не найден` });

async function body<T>(c: Context, schema: z.ZodType<T>): Promise<T> {
  const parsed = schema.safeParse(await c.req.json().catch(() => undefined));
  if (parsed.success) return parsed.data;
  throw new HTTPException(400, { message: z.prettifyError(parsed.error) });
}

/** Anything that is not a UUID cannot exist, and Postgres would answer it with a 500. */
function uuidParam(c: Context, what: string): string {
  const id = c.req.param('id');
  if (!z.uuid().safeParse(id).success) throw notFound(what);
  return id!;
}

async function getProject(c: Context): Promise<ProjectRow> {
  const [row] = await db.select().from(projects).where(eq(projects.id, uuidParam(c, 'Проект')));
  if (!row) throw notFound('Проект');
  return row;
}

const toProjectDTO = (row: ProjectRow): ProjectDTO => ({
  id: row.id,
  name: row.name,
  superProjectId: row.superProjectId,
  role: row.role,
  graph: row.graphJson,
  viewport: row.viewport,
  updatedAt: row.updatedAt.toISOString(),
});

export const app = new Hono().basePath('/api');

app.onError((error, c) => {
  if (error instanceof HTTPException) return c.json({ error: error.message }, error.status);
  if (error instanceof Refusal) return c.json({ error: error.message }, error.status);
  console.error(error);
  return c.json({ error: 'Внутренняя ошибка сервера' }, 500);
});
app.notFound((c) => c.json({ error: 'Не найдено' }, 404));

app.get('/health', async (c) => {
  await Promise.all([db.execute(sql`select 1`), redis.ping()]);
  return c.json({ ok: true });
});

const updateMark = z.object({ phase: z.enum(['building', 'restarting']), since: z.string() });

app.get('/update', async (c) => {
  const mark = updateMark.safeParse(JSON.parse((await redis.get(UPDATE_KEY)) ?? 'null'));
  return c.json((mark.success ? mark.data : null) satisfies UpdateDTO | null);
});

app.get('/system', async (c) => {
  const [workers, renders, requests] = await Promise.all([
    queue.getWorkers(),
    ...[queue, remoteQueue].map((q) => q.getJobCounts('active', 'waiting', 'delayed')),
  ] as const);
  const total = (state: string) => (renders?.[state] ?? 0) + (requests?.[state] ?? 0);
  return c.json({
    workers: workers.length,
    gpu: workers.filter((worker) => worker.rawname?.endsWith(`:w:${GPU_WORKER}`)).length,
    active: total('active'),
    waiting: total('waiting') + total('delayed'),
  } satisfies SystemDTO);
});

app.route('/', library);
app.route('/', characterRoutes);
app.route('/', dc0Routes);

/* ── The same editor for agents ──────────────────────────────────────────── */

app.all('/mcp', (c) => mcp(c.req.raw));

/* ── Projects ────────────────────────────────────────────────────────────── */

app.get('/projects', async (c) => {
  const rows = await db
    .select({
      id: projects.id,
      name: projects.name,
      superProjectId: projects.superProjectId,
      role: projects.role,
      updatedAt: projects.updatedAt,
      nodeCount: sql<number>`jsonb_array_length(${projects.graphJson} -> 'nodes')`.mapWith(Number),
      // The freshest rendered picture, or the first uploaded one for a brand new project.
      // `${projects}.id` on purpose: Drizzle prints `${projects.id}` as a bare "id" here.
      thumbKey: sql<string | null>`coalesce(
        (select v.value ->> 'thumbKey' from ${jobs} j, jsonb_each(j.outputs_json) v
          where j.project_id = ${projects}.id and v.value ->> 'thumbKey' is not null
          order by j.created_at desc limit 1),
        (select a.metadata_json ->> 'thumbKey' from ${mediaAssets} a
          where a.project_id = ${projects}.id and a.metadata_json ->> 'thumbKey' is not null
          order by a.created_at limit 1))`,
    })
    .from(projects)
    .orderBy(desc(projects.updatedAt));
  return c.json(
    rows.map(
      ({ thumbKey, updatedAt, ...row }): ProjectSummaryDTO => ({
        ...row,
        thumbUrl: thumbKey ? storage.url(thumbKey) : null,
        updatedAt: updatedAt.toISOString(),
      }),
    ),
  );
});

app.post('/projects', async (c) => {
  const { name, superProjectId = null } = await body(c, createProjectSchema);
  return c.json(toProjectDTO(await createProject(name, { superProjectId })), 201);
});

app.get('/projects/:id', async (c) => c.json(toProjectDTO(await getProject(c))));

app.patch('/projects/:id', async (c) => {
  const { id } = await getProject(c);
  const { name } = await body(c, renameProjectSchema);
  const [row] = await db
    .update(projects)
    .set({ name, updatedAt: new Date() })
    .where(eq(projects.id, id))
    .returning();
  return c.json(toProjectDTO(row!));
});

app.delete('/projects/:id', async (c) => {
  const { id } = await getProject(c);
  await deleteProject(id);
  return c.body(null, 204);
});

app.put('/projects/:id/super', async (c) => {
  const { id } = await getProject(c);
  const { superProjectId } = await body(c, moveProjectSchema);
  await moveProjects([id], superProjectId);
  return c.body(null, 204);
});

app.put('/projects/:id/role', async (c) => {
  const id = uuidParam(c, 'Проект');
  const { role } = await body(c, projectRoleSchema);
  await setProjectRole(id, role);
  return c.body(null, 204);
});

app.get('/renders', async (c) => c.json(await activeRenders()));

/* ── What agents hand over to be judged ──────────────────────────────────── */

app.get('/reviews', async (c) => c.json(await listReviews()));

app.patch('/reviews/:id', async (c) => {
  const id = uuidParam(c, 'Материал');
  const { status, comment } = await body(c, decideReviewSchema);
  return c.json(await decideReview(id, status, comment));
});

app.delete('/reviews/:id', async (c) => {
  await deleteReview(uuidParam(c, 'Материал'));
  return c.body(null, 204);
});

/* ── Super projects: folders of projects ─────────────────────────────────── */

const toSuperProjectDTO = ({ id, name, createdAt }: SuperProjectRow): SuperProjectDTO => ({
  id,
  name,
  createdAt: createdAt.toISOString(),
});

app.get('/super-projects', async (c) => c.json((await listSuperProjects()).map(toSuperProjectDTO)));

app.post('/super-projects', async (c) => {
  const { name } = await body(c, superProjectSchema);
  return c.json(toSuperProjectDTO(await createSuperProject(name)), 201);
});

app.patch('/super-projects/:id', async (c) => {
  const id = uuidParam(c, 'Суперпроект');
  const { name } = await body(c, superProjectSchema);
  return c.json(toSuperProjectDTO(await renameSuperProject(id, name)));
});

app.delete('/super-projects/:id', async (c) => {
  await deleteSuperProject(uuidParam(c, 'Суперпроект'));
  return c.body(null, 204);
});

/* ── Graph and runs ──────────────────────────────────────────────────────── */

app.put('/projects/:id/graph', async (c) => {
  const { id } = await getProject(c);
  const { graph, viewport, base } = await body(c, saveGraphSchema);
  // Resolve first: a graph that cannot be planned (a cycle) must not be stored either.
  const states = await graphStates(id, graph).catch((error: Error) => {
    throw new HTTPException(422, { message: error.message });
  });
  await writeGraph(id, graph, { viewport, base });
  return c.json(signStates(states));
});

app.get('/projects/:id/state', async (c) => {
  const project = await getProject(c);
  return c.json(signStates(await graphStates(project.id, project.graphJson)));
});

app.post('/projects/:id/runs', async (c) => {
  const project = await getProject(c);
  const options = await body(c, startRunSchema);
  const result = await startRun(project.id, project.graphJson, options);
  return c.json({ ...result, nodes: signStates(result.nodes) }, result.runId ? 201 : 200);
});

app.delete('/projects/:id/runs', async (c) => {
  const { id } = await getProject(c);
  return c.json({ canceled: await cancelRuns({ projectId: id }) });
});

app.get('/projects/:id/jobs', async (c) => {
  const { id } = await getProject(c);
  const rows = await db
    .select()
    .from(jobs)
    .where(eq(jobs.projectId, id))
    .orderBy(desc(jobs.createdAt))
    .limit(100);
  return c.json(rows.map((row) => signJob(toJobDTO(row))));
});

/* ── A project as a function: for other projects and over HTTP ──────────── */

app.get('/callables', async (c) => {
  const rows = await db.select({ id: projects.id, name: projects.name, graph: projects.graphJson }).from(projects);
  return c.json(rows.flatMap((row) => callableOf(row.id, row) ?? []));
});

/** Where the caller reached us, to give back links that work from there. */
const originOf = (c: Context) => `${c.req.header('x-forwarded-proto') ?? 'http'}://${c.req.header('host')}`;

app.get('/projects/:id/call', async (c) => c.json(doorsOf(await getProject(c))));

app.post('/projects/:id/call', async (c) => {
  const project = await getProject(c);
  const wait = Number(c.req.query('wait') ?? MAX_WAIT);
  const result = await callProject(project, c.req.raw, {
    origin: originOf(c),
    wait: Number.isFinite(wait) ? Math.min(MAX_WAIT, Math.max(0, wait)) : MAX_WAIT,
  });
  return c.json(result, result.status === 'running' ? 202 : result.status === 'completed' ? 200 : 422);
});

app.get('/projects/:id/call/:runId', async (c) => {
  const { id } = await getProject(c);
  const runId = c.req.param('runId');
  if (!z.uuid().safeParse(runId).success) throw notFound('Вызов');
  return c.json(await callStatus(id, runId, originOf(c)));
});

app.get('/cache/:hash/:output/download', async (c) => {
  const outputs = await findCached(c.req.param('hash'));
  const artifact = outputs?.[c.req.param('output')];
  if (!artifact || !isMediaArtifact(artifact)) throw notFound('Файл');
  const extension = artifact.s3Key.slice(artifact.s3Key.lastIndexOf('.'));
  const name = (c.req.query('name') || 'remppeg').replace(/[\\/:*?"<>|\r\n]+/g, ' ').trim();
  return c.redirect(storage.downloadUrl(artifact.s3Key, `${name}${extension}`));
});

/* ── Media library ───────────────────────────────────────────────────────── */

app.get('/projects/:id/assets', async (c) => {
  const { id } = await getProject(c);
  const rows = await db
    .select()
    .from(mediaAssets)
    .where(eq(mediaAssets.projectId, id))
    .orderBy(desc(mediaAssets.createdAt));
  return c.json(rows.map((row) => signAsset(toAssetDTO(row))));
});

/** Step 1: reserve a row and hand out a URL, so that bytes go from the browser to MinIO. */
app.post('/projects/:id/assets', async (c) => {
  const { id: projectId } = await getProject(c);
  const { name, size } = await body(c, createAssetSchema);
  const { row, uploadUrl } = await reserveUpload(projectId, name, size);
  return c.json({ asset: toAssetDTO(row), uploadUrl }, 201);
});

/** Step 2: the upload is done, let a worker probe it. */
app.post('/assets/:id/complete', async (c) => c.json(toAssetDTO(await completeUpload(uuidParam(c, 'Файл')))));

app.delete('/assets/:id', async (c) => {
  const id = uuidParam(c, 'Файл');
  const [row] = await db.delete(mediaAssets).where(eq(mediaAssets.id, id)).returning();
  if (!row) throw notFound('Файл');
  await storage.removePrefix(`${assetPrefix(row.projectId, id)}/`);
  return c.body(null, 204);
});

/* ── Neural networks from the catalogues of fal and Replicate ────────────── */

/** The provider's refusal is an answer for the user, not a failure of this server. */
const fromProvider = <T>(request: Promise<T>): Promise<T> =>
  request.catch((error) => {
    if (error instanceof NodeError) throw new HTTPException(422, { message: error.message });
    throw error;
  });

app.get('/models', async (c) => c.json(await listModels()));

app.get('/catalog', async (c) => {
  const parsed = searchCatalogSchema.safeParse(c.req.query());
  if (!parsed.success) throw new HTTPException(400, { message: z.prettifyError(parsed.error) });
  return c.json(await fromProvider(searchModels(parsed.data.provider, parsed.data.query)));
});

app.post('/models', async (c) => {
  const { provider, model } = await body(c, addModelSchema);
  return c.json(await fromProvider(addModel(provider, model)), 201);
});

/* ── Remotion projects: an archive comes in, a node comes out ────────────── */

app.post('/remotion/uploads', async (c) => {
  const { size } = await body(c, createProjectUploadSchema);
  if (size > MAX_PROJECT_BYTES) throw new HTTPException(413, { message: 'Архив больше 200 МБ: уберите node_modules и лишние файлы' });
  const id = crypto.randomUUID();
  await setProjectUpload(id, { state: 'uploading' });
  return c.json({ id, uploadUrl: storage.uploadUrl(uploadKey(id)) }, 201);
});

const getUpload = async (c: Context) => {
  const id = uuidParam(c, 'Проект');
  const upload = await getProjectUpload(id);
  if (!upload) throw notFound('Проект');
  return { id, upload };
};

app.post('/remotion/uploads/:id/complete', async (c) => {
  const { id, upload } = await getUpload(c);
  if (upload.state !== 'uploading') return c.json(upload);
  if (!(await storage.exists(uploadKey(id)))) throw new HTTPException(409, { message: 'Архив ещё не загружен в хранилище' });
  if ((await storage.size(uploadKey(id))) > MAX_PROJECT_BYTES) {
    await storage.removePrefix(uploadKey(id));
    throw new HTTPException(413, { message: 'Архив больше 200 МБ' });
  }
  await setProjectUpload(id, { state: 'processing' });
  await queue.add('remotion.prepare', { uploadId: id }, { jobId: `remotion-${id}`, attempts: 1 });
  return c.json({ state: 'processing' });
});

app.get('/remotion/uploads/:id', async (c) => c.json((await getUpload(c)).upload));

/* ── Keystore: secrets come in and never go out ──────────────────────────── */

const accountAnswer = async (id: string) => {
  const [account] = await listKeyAccounts(id);
  if (!account) throw notFound('Аккаунт');
  return account;
};

async function getAccount(id: string) {
  const [row] = await db.select().from(keyAccounts).where(eq(keyAccounts.id, id));
  if (!row) throw notFound('Аккаунт');
  return row;
}

/** A proxy is stored only after it has worked once. */
const tryProxy = (accountId: string, text: string | null) =>
  text === null
    ? NO_PROXY
    : sealProxy(accountId, text).catch((error: Error) => {
        throw new HTTPException(422, { message: error.message });
      });

app.get('/license', async (c) => c.json(await licenseStatus()));

app.post('/license', async (c) => {
  const { password } = await body(c, activateLicenseSchema);
  if (!(await activateLicense(password))) throw new HTTPException(403, { message: 'Пароль не подходит' });
  return c.json(await licenseStatus());
});

app.delete('/license', async (c) => {
  await deactivateLicense();
  return c.json(await licenseStatus());
});

app.get('/keystore', async (c) => c.json(await listKeyAccounts()));

app.post('/keystore', async (c) => {
  const { proxy, ...values } = await body(c, createKeyAccountSchema);
  const id = crypto.randomUUID();
  await db.insert(keyAccounts).values({ id, ...values, ...(await tryProxy(id, proxy)) });
  return c.json(await accountAnswer(id), 201);
});

app.patch('/keystore/:id', async (c) => {
  const { id } = await getAccount(uuidParam(c, 'Аккаунт'));
  await db.update(keyAccounts).set(await body(c, renameKeyAccountSchema)).where(eq(keyAccounts.id, id));
  return c.json(await accountAnswer(id));
});

app.delete('/keystore/:id', async (c) => {
  const { id } = await getAccount(uuidParam(c, 'Аккаунт'));
  await db.delete(keyAccounts).where(eq(keyAccounts.id, id));
  return c.body(null, 204);
});

app.put('/keystore/:id/proxy', async (c) => {
  const { id } = await getAccount(uuidParam(c, 'Аккаунт'));
  const { proxy } = await body(c, setProxySchema);
  const [account] = await db.update(keyAccounts).set(await tryProxy(id, proxy)).where(eq(keyAccounts.id, id)).returning();
  // Keys that could not be checked before may have been waiting for exactly this.
  const waiting = and(eq(apiKeys.accountId, id), eq(apiKeys.state, 'unchecked'));
  if (proxy) await Promise.all((await db.select().from(apiKeys).where(waiting)).map((key) => refreshKey(key, account!)));
  return c.json(await accountAnswer(id));
});

app.post('/keystore/:id/proxy/check', async (c) => {
  const account = await getAccount(uuidParam(c, 'Аккаунт'));
  await refreshProxy(account);
  return c.json(await accountAnswer(account.id));
});

app.post('/keystore/:id/keys', async (c) => {
  const account = await getAccount(uuidParam(c, 'Аккаунт'));
  const { key } = await body(c, addKeySchema);
  const row = await addKey(account.id, account.provider, key);
  if (!row) throw new HTTPException(409, { message: 'Такой ключ уже сохранён' });
  await refreshKey(row, account);
  return c.json(await accountAnswer(account.id), 201);
});

app.post('/keys/:id/check', async (c) => {
  const [row] = await db.select().from(apiKeys).where(eq(apiKeys.id, uuidParam(c, 'Ключ')));
  if (!row) throw notFound('Ключ');
  await refreshKey(row, await getAccount(row.accountId));
  return c.json(await accountAnswer(row.accountId));
});

app.delete('/keys/:id', async (c) => {
  const [row] = await db.delete(apiKeys).where(eq(apiKeys.id, uuidParam(c, 'Ключ'))).returning();
  if (!row) throw notFound('Ключ');
  return c.body(null, 204);
});
