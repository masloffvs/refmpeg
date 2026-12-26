import type { ProjectUploadDTO } from '@remppeg/protocol';
import { redis } from './redis.ts';


/** Largest archive of a project. */
export const MAX_PROJECT_BYTES = 200 * 1024 * 1024;

const memory = (id: string) => `remppeg:remotion:${id}`;
export const uploadKey = (id: string) => `remotion/uploads/${id}.zip`;
export const archiveKey = (sha: string) => `remotion/${sha}.zip`;

export const setProjectUpload = (id: string, upload: ProjectUploadDTO) =>
  redis.set(memory(id), JSON.stringify(upload), 'EX', 24 * 3600);

export async function getProjectUpload(id: string): Promise<ProjectUploadDTO | null> {
  const saved = await redis.get(memory(id));
  return saved ? (JSON.parse(saved) as ProjectUploadDTO) : null;
}
