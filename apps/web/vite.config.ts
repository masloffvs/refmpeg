import { execFileSync } from 'node:child_process';
import babel from '@rolldown/plugin-babel';
import tailwindcss from '@tailwindcss/vite';
import react, { reactCompilerPreset } from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { version } from './package.json';
import { materialSymbols } from './vite-icons.ts';

/** Without `bun run dev:api` next to it, the dev server talks to the stack in Docker. */
const GATEWAY = 'http://localhost:8090';
const API = process.env.API_URL ?? GATEWAY;
const S3 = process.env.S3_URL ?? GATEWAY;

function revision() {
  if (process.env.APP_REVISION) return process.env.APP_REVISION;
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    // A standalone Docker build has no Git checkout.
    return null;
  }
}

export default defineConfig({
  define: {
    __BUILD__: JSON.stringify({ version, revision: revision(), builtAt: new Date().toISOString() }),
  },
  plugins: [
    materialSymbols(['src', '../../packages/nodes/src', '../../packages/node-sdk/src']),
    react(),
    babel({ presets: [reactCompilerPreset()] }),
    tailwindcss(),
  ],
  server: {
    port: 5173,
    proxy: {
      '/api': API,
      '/ws': { target: API.replace(/^http/, 'ws'), ws: true },
      // Links are signed for the address of MinIO, not for the one in the address bar.
      '/remppeg/': { target: S3, changeOrigin: true },
    },
  },
});
