import { NodeError } from '@remppeg/node-sdk';
import {
  apipassModel, defineStored, falSource, hubMappings, huggingFaceModel, isApipassTask, isHubTask, isModelType, pickProvider, readModel,
  registry, replicateSource, tookenModel, tookenPrice, tookenTask,
  type CatalogProvider, type ModelManifest, type ModelSource, type StoredManifest, type TookenInfo,
} from '@remppeg/nodes';
import type { CatalogModelDTO } from '@remppeg/protocol';
import { asc, desc, eq, inArray } from 'drizzle-orm';
import { db } from './db.ts';
import { directFetch, fetchFor, NoKeyError, withKey } from './keystore.ts';
import { keyErrorFrom, refusalText } from './providers.ts';
import type { Fetch } from './proxy.ts';
import { keyAccounts, models } from './schema.ts';

const LABEL = { fal: 'fal.ai', replicate: 'Replicate' } as const;
type ListedProvider = keyof typeof LABEL;

/** An answer may start and then stop, which some networks do to sites they do not like. */
const bodyOf = (label: string, response: Response) =>
  response.text().catch(() => {
    throw new NodeError(`${label} не отдал ответ целиком: связь обрывается. Если так каждый раз, задайте его аккаунту прокси`);
  });

/** Asks the catalogue with a key of any account of the provider, through the proxy of that account. */
async function ask(provider: ListedProvider, url: string): Promise<any> {
  const get = async (fetch: Fetch, headers: Record<string, string>) => {
    const response = await fetch(url, { headers, redirect: 'manual', signal: AbortSignal.timeout(20_000) }).catch((error) => {
      throw error instanceof NodeError ? error : new NodeError(`Каталог ${LABEL[provider]} не отвечает`);
    });
    const body = await bodyOf(LABEL[provider], response);
    if (response.ok) return JSON.parse(body);
    const refused = headers.authorization ? keyErrorFrom(response.status, body, response.headers.get('retry-after')) : null;
    if (refused) throw refused;
    if (response.status === 404) throw new NodeError(`На ${LABEL[provider]} нет такой модели`);
    if (response.status === 429) throw new NodeError(`${LABEL[provider]} просит подождать: слишком много запросов. С ключом лимит выше`);
    throw new NodeError(`Каталог ${LABEL[provider]}: ${refusalText(response.status, body)}`);
  };
  const [account] = await db
    .select()
    .from(keyAccounts)
    .where(eq(keyAccounts.provider, provider))
    .orderBy(asc(keyAccounts.createdAt))
    .limit(1);
  // The catalogue of fal is open to everybody, the one of Replicate is not.
  if (!account) {
    if (provider === 'fal') return get(directFetch, {});
    throw new NodeError('Каталог Replicate открывается только с ключом: добавьте его на странице «Ключи»');
  }
  const scheme = provider === 'fal' ? 'Key' : 'Bearer';
  try {
    return await withKey(account.id, ({ key, fetch }) => get(fetch, { authorization: `${scheme} ${key}` }));
  } catch (error) {
    if (provider !== 'fal' || !(error instanceof NoKeyError)) throw error;
    return get(await fetchFor(account), {});
  }
}

const text = (value: unknown) => (typeof value === 'string' ? value : '');

const OPEN = { huggingface: 'Hugging Face', apipass: 'ApiPass', tooken: 'Tooken' } as const;

/** A catalogue that is open to everybody: no key is spent on looking, only the proxy of an account is used. */
async function askOpen(provider: keyof typeof OPEN, url: string, missing: string): Promise<any> {
  const label = OPEN[provider];
  const [account] = await db
    .select()
    .from(keyAccounts)
    .where(eq(keyAccounts.provider, provider))
    .orderBy(asc(keyAccounts.createdAt))
    .limit(1);
  const fetch = account ? await fetchFor(account) : directFetch;
  const response = await fetch(url, { signal: AbortSignal.timeout(20_000) }).catch((error) => {
    throw error instanceof NodeError ? error : new NodeError(`Каталог ${label} не отвечает`);
  });
  const body = await bodyOf(label, response);
  if (response.ok) return JSON.parse(body);
  // Hugging Face answers about a model that does not exist like about a private one.
  if (response.status === 401 || response.status === 404) throw new NodeError(missing);
  throw new NodeError(`Каталог ${label}: ${refusalText(response.status, body)}`);
}
const askHub = (path: string) =>
  askOpen('huggingface', `https://huggingface.co/api/models${path}`, 'На Hugging Face нет такой открытой модели');
const askApipass = (path: string) => askOpen('apipass', `https://api.apipass.dev/v1/models${path}`, 'На ApiPass нет такой модели');

async function searchApipass(query: string): Promise<CatalogModelDTO[]> {
  const { models: groups } = await askApipass('');
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return (groups as any[])
    .flatMap((group) =>
      (group.endpoints as any[])
        .filter((endpoint) => isApipassTask(endpoint.task_type))
        .filter((endpoint) => {
          const about = `${endpoint.name} ${endpoint.display_name} ${endpoint.task_type} ${group.display_name} ${group.brand}`.toLowerCase();
          return words.every((word) => about.includes(word));
        })
        .map((endpoint) => ({
          provider: 'apipass' as const,
          model: text(endpoint.name),
          title: text(endpoint.display_name) || text(endpoint.name),
          description: text(group.description),
          category: text(endpoint.task_type_name),
          imageUrl: group.thumbnail_url ?? null,
        })),
    )
    .slice(0, 60);
}

async function describeApipass(model: string): Promise<ModelManifest> {
  const info = await askApipass(`/types/${encodeURIComponent(model)}`);
  if (!isApipassTask(info.task_type ?? '')) throw new NodeError('Модели для соцсетей редактор не запускает');
  const manifest = apipassModel(info);
  if (!manifest) throw new NodeError('У этой модели нет описания входов: запустить её нодой нельзя');
  return manifest;
}
/** The whole catalogue of Tooken is one answer. */
async function tookenModels(): Promise<TookenInfo[]> {
  const { data } = await askOpen('tooken', 'https://tooken.club/api/club/catalog', 'Каталог Tooken не открывается');
  return data?.models ?? [];
}

const TOOKEN_TASKS = { video: 'видео', chat: 'текст' };

async function searchTooken(query: string): Promise<CatalogModelDTO[]> {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const found = (await tookenModels()).flatMap((info) => {
    const task = tookenTask(info);
    if (!task) return [];
    const about = `${info.id} ${info.display_name} ${info.vendor} ${task} ${TOOKEN_TASKS[task]}`.toLowerCase();
    if (!words.every((word) => about.includes(word))) return [];
    return [{
      provider: 'tooken' as const,
      model: info.id,
      title: text(info.display_name) || info.id,
      description: tookenPrice(info),
      category: [TOOKEN_TASKS[task], tookenPrice(info)].filter(Boolean).join(' · '),
      imageUrl: null,
    }];
  });
  // Video models are few, and a long list of language models must not bury them.
  return found.sort((a, b) => Number(b.category.startsWith('видео')) - Number(a.category.startsWith('видео'))).slice(0, 60);
}

async function describeTooken(model: string): Promise<ModelManifest> {
  const info = (await tookenModels()).find(({ id }) => id === model);
  if (!info) throw new NodeError('На Tooken нет такой модели');
  const manifest = tookenModel(info);
  if (!manifest) throw new NodeError('Из моделей Tooken редактор запускает только видео и текст');
  return manifest;
}

const HUB_FIELDS = 'expand[]=pipeline_tag&expand[]=inferenceProviderMapping';

async function searchHub(query: string): Promise<CatalogModelDTO[]> {
  const search = new URLSearchParams({
    inference_provider: 'all', sort: 'trendingScore', limit: '100', ...(query ? { search: query } : {}),
  });
  const found: any[] = await askHub(`?${search}&${HUB_FIELDS}`);
  return found
    .filter(({ pipeline_tag: task, inferenceProviderMapping }) => isHubTask(task) && pickProvider(hubMappings(inferenceProviderMapping), task))
    .slice(0, 30)
    .map(({ id, pipeline_tag, inferenceProviderMapping }) => ({
      provider: 'huggingface' as const,
      model: id,
      title: id.split('/').at(-1),
      description: `Запускают: ${hubMappings(inferenceProviderMapping).filter((m) => m.status === 'live').map((m) => m.provider).join(', ')}`,
      category: pipeline_tag,
      imageUrl: null,
    }));
}

async function describeHub(model: string): Promise<ModelManifest> {
  const { id, pipeline_tag: task, inferenceProviderMapping } = await askHub(`/${model}?${HUB_FIELDS}`);
  if (!isHubTask(task)) throw new NodeError(`Задача «${task ?? 'не указана'}» пока не поддерживается`);
  if (!pickProvider(hubMappings(inferenceProviderMapping), task)) {
    throw new NodeError('Эту модель не запускает ни один поддерживаемый провайдер Hugging Face');
  }
  return huggingFaceModel(id, task);
}

export async function searchModels(provider: CatalogProvider, query: string): Promise<CatalogModelDTO[]> {
  if (provider === 'huggingface') return searchHub(query);
  if (provider === 'apipass') return searchApipass(query);
  if (provider === 'tooken') return searchTooken(query);
  if (provider === 'fal') {
    const search = new URLSearchParams({ limit: '30', status: 'active', ...(query ? { q: query } : {}) });
    const { models: found } = await ask('fal', `https://api.fal.ai/v1/models?${search}`);
    return (found as any[]).map(({ endpoint_id, metadata }) => ({
      provider,
      model: endpoint_id,
      title: text(metadata?.display_name) || endpoint_id,
      description: text(metadata?.description),
      category: text(metadata?.category),
      imageUrl: metadata?.thumbnail_url ?? null,
    }));
  }
  const toCard = (model: any, category = ''): CatalogModelDTO => ({
    provider,
    model: `${model.owner}/${model.name}`,
    title: text(model.name),
    description: text(model.description),
    category,
    imageUrl: model.cover_image_url ?? null,
  });
  if (query) {
    const { models: found } = await ask('replicate', `https://api.replicate.com/v1/search?${new URLSearchParams({ query, limit: '30' })}`);
    return (found as any[]).map(({ model, metadata }) => toCard(model, text(metadata?.tags?.[0])));
  }
  const { models: official } = await ask('replicate', 'https://api.replicate.com/v1/collections/official');
  return (official as any[]).slice(0, 60).map((model) => toCard(model));
}

async function describe(provider: CatalogProvider, model: string): Promise<ModelManifest> {
  if (provider === 'huggingface') return describeHub(model);
  if (provider === 'apipass') return describeApipass(model);
  if (provider === 'tooken') return describeTooken(model);
  let source: ModelSource | null;
  if (provider === 'fal') {
    const search = new URLSearchParams({ endpoint_id: model, expand: 'openapi-3.0' });
    const { models: found } = await ask('fal', `https://api.fal.ai/v1/models?${search}`);
    if (!found?.[0]) throw new NodeError('На fal.ai нет такой модели');
    source = falSource(found[0]);
  } else {
    source = replicateSource(await ask('replicate', `https://api.replicate.com/v1/models/${model}`));
  }
  if (!source) throw new NodeError('У этой модели нет описания входов и выходов: запустить её нодой нельзя');
  return readModel(source);
}

/** Reads the model's schema, turns it into a node and remembers it for every project. */
export async function addModel(provider: CatalogProvider, model: string): Promise<ModelManifest> {
  const manifest = await describe(provider, model);
  await saveNode(manifest);
  return manifest;
}

export const listModels = async (): Promise<StoredManifest[]> =>
  (await db.select().from(models).orderBy(desc(models.updatedAt))).map((row) => row.manifest);

/** Makes `registry` know the models among these node types. Another process may have added them. */
export async function loadModels(types: Iterable<string>): Promise<void> {
  const wanted = [...new Set(types)].filter(isModelType);
  if (wanted.length === 0) return;
  const rows = await db.select().from(models).where(inArray(models.type, wanted));
  for (const { manifest } of rows) registry.add(defineStored(manifest));
}

/** Keeps a manifest, replacing the one of the same node type. */
export async function saveNode(manifest: StoredManifest): Promise<void> {
  // Throws here, not in every editor, if the description cannot be a node.
  registry.add(defineStored(manifest));
  await db
    .insert(models)
    .values({ type: manifest.type, manifest })
    .onConflictDoUpdate({ target: models.type, set: { manifest, updatedAt: new Date() } });
}
