import babel from '@rolldown/plugin-babel';
import tailwindcss from '@tailwindcss/vite';
import react, { reactCompilerPreset } from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { materialSymbols } from './vite-icons.ts';

/** Without `bun run dev:api` next to it, the dev server talks to the stack in Docker. */
const GATEWAY = 'http://localhost:8090';
const API = process.env.API_URL ?? GATEWAY;
const S3 = process.env.S3_URL ?? GATEWAY;

export default defineConfig({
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
