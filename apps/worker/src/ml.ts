/** MediaPipe and Whisper live in a service of their own: Python, with the models inside. */
import { env } from '@remppeg/infra';
import type { MlTask } from '@remppeg/node-sdk';
import { runJob, type Service } from './service.ts';

const SERVICE: Service = { url: env.ML_URL, key: 'ml', label: 'MediaPipe' };

interface Options {
  signal: AbortSignal;
  tempFile(extension: string): string;
  report(percent: number): void;
}

export async function runMl({ task, inputs, options }: MlTask, run: Options): Promise<Record<string, string>> {
  const uploads: Record<string, string> = {};
  const names: Record<string, string> = {};
  for (const [name, file] of Object.entries(inputs)) {
    names[name] = `${name}${file.path.slice(file.path.lastIndexOf('.'))}`;
    uploads[names[name]] = file.path;
  }
  return runJob(SERVICE, { uploads, spec: { task, inputs: names, options }, ...run });
}
