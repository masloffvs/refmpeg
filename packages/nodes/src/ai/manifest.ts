import type { FieldKind, MediaKind } from '@remppeg/node-sdk';

export type CatalogProvider = 'fal' | 'replicate' | 'huggingface' | 'apipass' | 'tooken';

interface FieldBase {
  /** Unique inside the model; becomes the name of a param or a port. */
  name: string;
  /** Where the value goes in the provider's JSON. */
  path: string[];
  label: string;
  description?: string;
  required: boolean;
  /** Inside an object that may be left out as a whole. */
  optionalParent?: boolean;
}
export type ModelField = FieldBase &
  (
    | { type: 'media'; accepts: MediaKind[]; /** The provider takes an array of up to `max` files. */ max?: number }
    | { type: 'number'; integer: boolean; min?: number; max?: number; default?: number }
    | { type: 'boolean'; default: boolean }
    | { type: 'select'; options: (string | number | boolean)[]; default?: string | number | boolean }
    | { type: 'text'; multiline: boolean; default?: string; maxLength?: number }
    /** Anything the inspector has no control for is edited as JSON. */
    | { type: 'json'; shape: 'array' | 'object' | 'any'; default?: unknown; example?: unknown }
  );

export interface ModelOutput {
  name: string;
  path: string[];
  label: string;
  kind: FieldKind;
  /** The provider returns an array; its first `max` files get a port each. */
  max?: number;
  /** A file that is none of video, audio and image comes out as its URL. */
  link?: boolean;
}

/** What a model takes and returns, worked out once from the provider's schema and stored. */
export interface ModelManifest {
  /** Type of the node: `fal:fal-ai/flux/dev`. */
  type: string;
  provider: CatalogProvider;
  model: string;
  /** Replicate: community models run by version, official ones by name. Hugging Face, ApiPass and Tooken: the task. */
  version: string | null;
  title: string;
  description: string;
  fields: ModelField[];
  outputs: ModelOutput[];
}

export const modelType = (provider: CatalogProvider, model: string) => `${provider}:${model}`;
export const isModelType = (type: string) => /^(fal|replicate|huggingface|apipass|tooken|remotion):/.test(type);
