import type { CharacterView, Graph } from '@remppeg/node-sdk';
import type { Callable, ModelManifest, StoredManifest } from '@remppeg/nodes';
import type {
  AssetDTO, CatalogModelDTO, CharacterDTO, CleanupResultDTO, CleanupSettingsDTO, Dc0BackupDTO, Dc0DTO, Dc0Settings, MediaItemDTO, StorageDTO, JobDTO, KeyAccountDTO, LicenseDTO, NodeStates, ProjectDTO, ProjectRole, ProjectSummaryDTO, ProjectUploadDTO, ProviderId, RenderDTO, ReviewDTO, ReviewStatus, RunResultDTO, SuperProjectDTO,
  SystemDTO, UpdateDTO, Viewport,
} from '@remppeg/protocol';

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const response = await fetch(`/api${path}`, {
    method,
    ...(body === undefined
      ? {}
      : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
  }).catch(() => {
    throw new ApiError('Нет связи с сервером', 0);
  });
  if (response.status === 204) return undefined as T;
  const data = (await response.json().catch(() => null)) as T & { error?: string };
  if (!response.ok) throw new ApiError(data?.error ?? `Ошибка ${response.status}`, response.status);
  return data;
}

export const api = {
  license: () => request<LicenseDTO>('GET', '/license'),
  activate: (password: string) => request<LicenseDTO>('POST', '/license', { password }),
  deactivate: () => request<LicenseDTO>('DELETE', '/license'),
  projects: () => request<ProjectSummaryDTO[]>('GET', '/projects'),
  createProject: (name: string, superProjectId: string | null = null) =>
    request<ProjectDTO>('POST', '/projects', { name, superProjectId }),
  superProjects: () => request<SuperProjectDTO[]>('GET', '/super-projects'),
  createSuperProject: (name: string) => request<SuperProjectDTO>('POST', '/super-projects', { name }),
  renameSuperProject: (id: string, name: string) => request<SuperProjectDTO>('PATCH', `/super-projects/${id}`, { name }),
  deleteSuperProject: (id: string) => request<void>('DELETE', `/super-projects/${id}`),
  moveProject: (id: string, superProjectId: string | null) => request<void>('PUT', `/projects/${id}/super`, { superProjectId }),
  setRole: (id: string, role: ProjectRole | null) => request<void>('PUT', `/projects/${id}/role`, { role }),
  renders: () => request<RenderDTO[]>('GET', '/renders'),
  reviews: () => request<ReviewDTO[]>('GET', '/reviews'),
  decideReview: (id: string, status: ReviewStatus, comment: string) => request<ReviewDTO>('PATCH', `/reviews/${id}`, { status, comment }),
  deleteReview: (id: string) => request<void>('DELETE', `/reviews/${id}`),
  project: (id: string) => request<ProjectDTO>('GET', `/projects/${id}`),
  renameProject: (id: string, name: string) => request<ProjectDTO>('PATCH', `/projects/${id}`, { name }),
  deleteProject: (id: string) => request<void>('DELETE', `/projects/${id}`),

  saveGraph: (id: string, graph: Graph, viewport: Viewport | null, base?: string) =>
    request<NodeStates>('PUT', `/projects/${id}/graph`, { graph, viewport, base }),
  state: (id: string) => request<NodeStates>('GET', `/projects/${id}/state`),
  run: (id: string, targets: string[], force: boolean, draft: boolean) =>
    request<RunResultDTO>('POST', `/projects/${id}/runs`, { targets, force, draft }),
  cancel: (id: string) => request<{ canceled: number }>('DELETE', `/projects/${id}/runs`),
  jobs: (id: string) => request<JobDTO[]>('GET', `/projects/${id}/jobs`),

  assets: (id: string) => request<AssetDTO[]>('GET', `/projects/${id}/assets`),
  createAsset: (id: string, name: string, size: number) =>
    request<{ asset: AssetDTO; uploadUrl: string }>('POST', `/projects/${id}/assets`, { name, size }),
  completeAsset: (id: string) => request<AssetDTO>('POST', `/assets/${id}/complete`),
  deleteAsset: (id: string) => request<void>('DELETE', `/assets/${id}`),

  characters: () => request<CharacterDTO[]>('GET', '/characters'),
  character: (id: string) => request<CharacterDTO>('GET', `/characters/${id}`),
  createCharacter: (name: string) => request<CharacterDTO>('POST', '/characters', { name }),
  updateCharacter: (id: string, changes: { name?: string; description?: string }) =>
    request<CharacterDTO>('PATCH', `/characters/${id}`, changes),
  deleteCharacter: (id: string) => request<void>('DELETE', `/characters/${id}`),
  createPhoto: (characterId: string, name: string, size: number, view: CharacterView) =>
    request<{ id: string; uploadUrl: string }>('POST', `/characters/${characterId}/photos`, { name, size, view }),
  completePhoto: (id: string) => request<CharacterDTO>('POST', `/character-photos/${id}/complete`, {}),
  movePhoto: (id: string, view: CharacterView) => request<CharacterDTO>('PATCH', `/character-photos/${id}`, { view }),
  deletePhoto: (id: string) => request<CharacterDTO>('DELETE', `/character-photos/${id}`),

  media: () => request<MediaItemDTO[]>('GET', '/media'),
  deleteMedia: (ids: string[]) => request<CleanupResultDTO>('POST', '/media/delete', { ids }),
  cleanup: (rules: { renders: boolean; uploads: boolean; olderThanDays: number; keepUsed: boolean; dryRun: boolean }) =>
    request<CleanupResultDTO>('POST', '/storage/cleanup', rules),
  storage: () => request<StorageDTO>('GET', '/storage'),
  saveCleanupSettings: (settings: CleanupSettingsDTO) => request<StorageDTO>('PUT', '/storage/settings', settings),
  connectDisk: (name: string) => request<StorageDTO>('POST', `/storage/disks/${encodeURIComponent(name)}/connect`),
  removeDisk: (name: string) => request<StorageDTO>('DELETE', `/storage/disks/${encodeURIComponent(name)}`),
  setPrimaryDisk: (disk: string | null) => request<StorageDTO>('POST', '/storage/primary', { disk }),
  moveFiles: (disk: string | null) => request<StorageDTO>('POST', '/storage/move', { disk }),

  keyAccounts: () => request<KeyAccountDTO[]>('GET', '/keystore'),
  createKeyAccount: (provider: ProviderId, name: string, proxy: string | null) =>
    request<KeyAccountDTO>('POST', '/keystore', { provider, name, proxy }),
  renameKeyAccount: (id: string, name: string) => request<KeyAccountDTO>('PATCH', `/keystore/${id}`, { name }),
  deleteKeyAccount: (id: string) => request<void>('DELETE', `/keystore/${id}`),
  setProxy: (accountId: string, proxy: string | null) =>
    request<KeyAccountDTO>('PUT', `/keystore/${accountId}/proxy`, { proxy }),
  checkProxy: (accountId: string) => request<KeyAccountDTO>('POST', `/keystore/${accountId}/proxy/check`),
  addKey: (accountId: string, key: string) => request<KeyAccountDTO>('POST', `/keystore/${accountId}/keys`, { key }),
  checkKey: (id: string) => request<KeyAccountDTO>('POST', `/keys/${id}/check`),
  deleteKey: (id: string) => request<void>('DELETE', `/keys/${id}`),

  dc0: () => request<Dc0DTO>('GET', '/dc0'),
  saveDc0: (settings: Dc0Settings) => request<Dc0DTO>('PUT', '/dc0', settings),
  removeDc0: () => request<Dc0DTO>('DELETE', '/dc0'),
  sendToDc0: () => request<Dc0DTO>('POST', '/dc0/send'),
  dc0Backups: () => request<Dc0BackupDTO[]>('GET', '/dc0/backups'),
  restoreFromDc0: (versions: string[]) => request<Dc0DTO>('POST', '/dc0/restore', { versions }),

  models: () => request<StoredManifest[]>('GET', '/models'),
  callables: () => request<Callable[]>('GET', '/callables'),
  searchModels: (provider: CatalogModelDTO['provider'], query: string) =>
    request<CatalogModelDTO[]>('GET', `/catalog?${new URLSearchParams({ provider, query })}`),
  addModel: (provider: CatalogModelDTO['provider'], model: string) =>
    request<ModelManifest>('POST', '/models', { provider, model }),

  createProjectUpload: (name: string, size: number) =>
    request<{ id: string; uploadUrl: string }>('POST', '/remotion/uploads', { name, size }),
  completeProjectUpload: (id: string) => request<ProjectUploadDTO>('POST', `/remotion/uploads/${id}/complete`),
  projectUpload: (id: string) => request<ProjectUploadDTO>('GET', `/remotion/uploads/${id}`),

  system: () => request<SystemDTO>('GET', '/system'),
  update: () => request<UpdateDTO | null>('GET', '/update'),
  downloadUrl: (inputHash: string, output: string, name: string) =>
    `/api/cache/${inputHash}/${output}/download?name=${encodeURIComponent(name)}`,
};

/** Uploads share the browser's six connections per origin with the API, so they get half of them. */
let free = 3;
const waiting: (() => void)[] = [];

export async function uploadFile(url: string, file: File, onProgress: (percent: number) => void) {
  if (free > 0) free--;
  else await new Promise<void>((resolve) => waiting.push(resolve));
  try {
    await put(url, file, onProgress);
  } finally {
    const next = waiting.shift();
    if (next) next();
    else free++;
  }
}

/** fetch() cannot report upload progress, XMLHttpRequest can. */
function put(url: string, file: File, onProgress: (percent: number) => void) {
  return new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', url);
    xhr.upload.onprogress = (event) => onProgress((event.loaded / event.total) * 100);
    xhr.onload = () =>
      xhr.status < 300 ? resolve() : reject(new Error(`Хранилище ответило ${xhr.status}`));
    xhr.onerror = () => reject(new Error('Загрузка прервалась'));
    xhr.send(file);
  });
}
