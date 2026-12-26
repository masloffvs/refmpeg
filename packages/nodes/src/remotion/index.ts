import type { AnyNodeDefinition } from '@remppeg/node-sdk';
import { defineModel } from '../ai/define.ts';
import type { ModelManifest } from '../ai/manifest.ts';
import { defineRemotion } from './define.ts';
import type { RemotionManifest } from './manifest.ts';

export * from './define.ts';
export * from './manifest.ts';
export * from './prompt.ts';

/** Nodes that are not built in: models from the catalogues and uploaded Remotion projects. */
export type StoredManifest = ModelManifest | RemotionManifest;

export const defineStored = (manifest: StoredManifest): AnyNodeDefinition =>
  manifest.provider === 'remotion' ? defineRemotion(manifest) : defineModel(manifest);
