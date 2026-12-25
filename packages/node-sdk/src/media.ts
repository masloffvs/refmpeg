import { z } from 'zod';

/** Every kind of value that can travel along an edge. */
export const PORT_KINDS = ['video', 'audio', 'image', 'number', 'string'] as const;
export const MEDIA_KINDS = ['video', 'audio', 'image'] as const;

export type PortKind = (typeof PORT_KINDS)[number];
export type MediaKind = (typeof MEDIA_KINDS)[number];
export type ScalarKind = Exclude<PortKind, MediaKind>;

export const portKindSchema = z.enum(PORT_KINDS);
export const mediaKindSchema = z.enum(MEDIA_KINDS);

export const isMediaKind = (kind: PortKind): kind is MediaKind =>
  (MEDIA_KINDS as readonly string[]).includes(kind);

/** Normalised ffprobe output. Width/height are already rotated to display orientation. */
export const mediaInfoSchema = z.object({
  duration: z.number().nullable(),
  width: z.number().int().nullable(),
  height: z.number().int().nullable(),
  fps: z.number().nullable(),
  hasVideo: z.boolean(),
  hasAudio: z.boolean(),
  videoCodec: z.string().nullable(),
  audioCodec: z.string().nullable(),
  pixelFormat: z.string().nullable(),
  sampleRate: z.number().nullable(),
  bitrate: z.number().nullable(),
  format: z.string(),
  size: z.number(),
});
export type MediaInfo = z.infer<typeof mediaInfoSchema>;

/** What a media value looks like to `processing()`: a local file plus its probe. */
export interface MediaFile<K extends MediaKind = MediaKind> {
  readonly kind: K;
  readonly path: string;
  /** sha256 of the file contents. */
  readonly hash: string;
  readonly info: MediaInfo;
}

export const mediaFileSchema = <K extends MediaKind>(kinds: readonly K[]) =>
  z.object({
    kind: z.enum(kinds as unknown as [K, ...K[]]),
    path: z.string().min(1),
    hash: z.string().min(1),
    info: mediaInfoSchema,
  }) as unknown as z.ZodType<MediaFile<K>>;

/** What a value looks like at rest: in Postgres, in Redis events and on the client. */
export const mediaArtifactSchema = z.object({
  kind: mediaKindSchema,
  hash: z.string(),
  s3Key: z.string(),
  mimeType: z.string(),
  info: mediaInfoSchema,
  thumbKey: z.string().nullable(),
  /** Set only when the browser cannot decode the artifact itself (ProRes, HEVC, MKV…). */
  previewKey: z.string().nullable(),
});
export const numberArtifactSchema = z.object({
  kind: z.literal('number'),
  hash: z.string(),
  value: z.number(),
});
export const stringArtifactSchema = z.object({
  kind: z.literal('string'),
  hash: z.string(),
  value: z.string(),
});
export const artifactSchema = z.discriminatedUnion('kind', [
  mediaArtifactSchema,
  numberArtifactSchema,
  stringArtifactSchema,
]);

export type MediaArtifact = z.infer<typeof mediaArtifactSchema>;
export type NumberArtifact = z.infer<typeof numberArtifactSchema>;
export type StringArtifact = z.infer<typeof stringArtifactSchema>;
export type Artifact = z.infer<typeof artifactSchema>;

export const isMediaArtifact = (artifact: Artifact): artifact is MediaArtifact =>
  isMediaKind(artifact.kind);
