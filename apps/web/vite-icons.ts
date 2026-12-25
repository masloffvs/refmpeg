import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import icons from '@iconify-json/material-symbols/icons.json' with { type: 'json' };
import { getIcons } from '@iconify/utils';
import type { Plugin } from 'vite';

const MODULE = 'virtual:material-symbols';

/**
 * Bundles only the Material Symbols that the sources mention: the full set is over 10 MB.
 * A misspelled icon name fails the build instead of rendering an empty square.
 */
export function materialSymbols(roots: string[]): Plugin {
  let base = '';
  return {
    name: 'remppeg:material-symbols',
    configResolved: (config) => void (base = config.root),
    resolveId: (id) => (id === MODULE ? `\0${MODULE}` : undefined),
    async load(id) {
      if (id !== `\0${MODULE}`) return;
      const names = new Set<string>();
      for (const root of roots) {
        for (const file of await readdir(join(base, root), { recursive: true })) {
          if (!/\.tsx?$/.test(file)) continue;
          const path = join(base, root, file);
          this.addWatchFile(path);
          for (const match of (await readFile(path, 'utf8')).matchAll(/material-symbols:([a-z0-9-]+)/g)) {
            names.add(match[1]!);
          }
        }
      }
      const subset = getIcons(icons as Parameters<typeof getIcons>[0], [...names]);
      const missing = subset?.not_found ?? (subset ? [] : [...names]);
      if (missing.length > 0) this.error(`Unknown Material Symbols: ${missing.join(', ')}`);
      return `export default ${JSON.stringify(subset)}`;
    },
  };
}
