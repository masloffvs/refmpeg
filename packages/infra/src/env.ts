import { z } from 'zod';

const schema = z.object({
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().min(1),
  /** Where api and workers reach MinIO. Browsers go through a proxy that sends this host. */
  S3_ENDPOINT: z.url(),
  S3_BUCKET: z.string().default('remppeg'),
  S3_ACCESS_KEY: z.string().min(1),
  S3_SECRET_KEY: z.string().min(1),
  /** Holds the key that opens the stored API keys. */
  KEYSTORE_DIR: z.string().default('/keystore'),
  /**
   * Tests only: requests to providers go to `<url>/<host>/<path>` instead, so that nothing is
   * paid for. Accounts with a proxy are not affected.
   */
  PROVIDERS_URL: z.url().or(z.literal('')).default(''),
  /** The service that renders Remotion projects. */
  RENDERER_URL: z.url().default('http://renderer:3300'),
  /** The service with MediaPipe and Whisper. */
  ML_URL: z.url().default('http://ml:3400'),
});

function load() {
  const parsed = schema.safeParse(process.env);
  if (parsed.success) return parsed.data;
  console.error(`Invalid environment:\n${z.prettifyError(parsed.error)}`);
  process.exit(1);
}

export const env = load();
