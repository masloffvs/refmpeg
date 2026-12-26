/** The job protocol of the services beside the workers: the Remotion renderer and the ML service. */
import { setTimeout as sleep } from 'node:timers/promises';
import { NodeError } from '@remppeg/node-sdk';

export interface Service {
  url: string;
  /** Value of the `x-remppeg` header, which a request from a web page cannot carry. */
  key: string;
  label: string;
}

export async function call(service: Service, path: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`${service.url}${path}`, {
    ...init,
    headers: { 'x-remppeg': service.key, ...init.headers },
    // Building a project or loading a model takes minutes without a byte coming back.
    ...({ timeout: false } as object),
  });
}

const failure = async (response: Response) =>
  ((await response.json().catch(() => null)) as { error?: string } | null)?.error ?? `ответ ${response.status}`;

export async function ok(service: Service, response: Response): Promise<Response> {
  if (response.ok) return response;
  // 422 is about what was sent; anything else may pass on another attempt.
  if (response.status === 422) throw new NodeError(await failure(response));
  throw new Error(`${service.label}: ${await failure(response)}`);
}

interface Job {
  /** Files to hand over, by the name the service will know them under. */
  uploads: Record<string, string>;
  spec: object;
  signal: AbortSignal;
  tempFile(extension: string): string;
  report(percent: number): void;
}

/** Sends the files, waits for the work and brings every output back, by its name. */
export async function runJob(service: Service, { uploads, spec, signal, tempFile, report }: Job) {
  const send = async (path: string, init?: RequestInit) => ok(service, await call(service, path, { signal, ...init }));
  const { id } = (await (await send('/jobs', { method: 'POST' })).json()) as { id: string };
  try {
    for (const [name, path] of Object.entries(uploads)) {
      await send(`/jobs/${id}/files/${name}`, { method: 'PUT', body: Bun.file(path) });
    }
    await send(`/jobs/${id}/start`, { method: 'POST', body: JSON.stringify(spec) });
    let outputs: string[] = [];
    for (;;) {
      await sleep(1000, undefined, { signal });
      const job = (await (await send(`/jobs/${id}`)).json()) as {
        state: string; progress: number; error: string | null; outputs: string[];
      };
      if (job.state === 'error') throw new NodeError(`${service.label}: ${job.error}`);
      report(job.progress * 0.95);
      outputs = job.outputs;
      if (job.state === 'done') break;
    }
    const paths: Record<string, string> = {};
    for (const name of outputs) {
      const response = await send(`/jobs/${id}/outputs/${name}`);
      const file = response.headers.get('x-file') ?? '';
      const path = tempFile(file.slice(file.lastIndexOf('.')));
      await Bun.write(path, response);
      paths[name] = path;
    }
    return paths;
  } finally {
    // Also stops work that nobody waits for any more.
    await call(service, `/jobs/${id}`, { method: 'DELETE', signal: AbortSignal.timeout(10_000) }).catch(() => {});
  }
}
