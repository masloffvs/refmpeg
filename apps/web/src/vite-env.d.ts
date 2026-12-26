/// <reference types="vite/client" />
declare const __BUILD__: { version: string; revision: string | null; builtAt: string };
declare module 'virtual:material-symbols' {
  const collection: Parameters<typeof import('@iconify/react').addCollection>[0];
  export default collection;
}
declare module '@fontsource-variable/roboto-flex';
declare module '@fontsource-variable/roboto-mono';
