/**
 * The optional link to DC0 (github.com/masloffvs/dc0): renders are sent there and projects are backed
 * up there. The editor hands `dc0Schema` out as a file, and the server writes by the same tables.
 */
import { defineSchema } from 'dc0-connect/schema';
import { z } from 'zod';

export const DC0_TABLES = { files: 'remppeg_files', renders: 'remppeg_renders', backups: 'remppeg_backups' } as const;

/** `JSON.stringify` turns it into the file that "Import from JSON" of DC0 reads. */
export const dc0Schema = defineSchema({
  project: 'remppeg',
  tables: {
    // Sources of the projects, photos of characters and Remotion archives: each once, by its content.
    [DC0_TABLES.files]: {
      columns: { key: 'string!', name: 'string!', mime: 'string!', size: 'integer!', file: 'file!' },
      uniqueKey: ['key'],
      // Reading back its own backups must not cost the owner tokens.
      price: 0,
    },
    [DC0_TABLES.renders]: {
      columns: {
        project_id: 'string!', project: 'string!', node_id: 'string!', node: 'string!', node_type: 'string!',
        output: 'string!', kind: 'string!', rendered_at: 'datetime!',
        file: 'file', name: 'string', size: 'integer', duration: 'number', width: 'integer', height: 'integer',
        value: 'json',
      },
      sortBy: ['project_id'],
      price: 0,
    },
    // A row for every state of a project that was saved: older ones stay and can be restored.
    [DC0_TABLES.backups]: {
      columns: { project_id: 'string!', name: 'string!', saved_at: 'datetime!', nodes: 'integer!', snapshot: 'json!' },
      sortBy: ['project_id'],
      price: 0,
    },
  },
  materializer: {
    name: 'remppeg-restore',
    tables: { [DC0_TABLES.files]: true, [DC0_TABLES.renders]: true, [DC0_TABLES.backups]: true },
  },
});

const key = z.string().trim().min(1, 'Введите ключ').max(500);

export const dc0SettingsSchema = z.object({
  url: z.string().trim().max(500).regex(/^https?:\/\/[^/\s?#]+[^\s?#]*$/i, 'Адрес DC0 начинается с http:// или https://'),
  /** Left out, the stored one stays. Never sent back to the browser. */
  projectKey: key.optional(),
  /** Reads the backups back. Null forgets it. */
  materializerKey: key.nullable().optional(),
  renders: z.boolean(),
  backups: z.boolean(),
});
export type Dc0Settings = z.infer<typeof dc0SettingsSchema>;

export const dc0RestoreSchema = z.object({ versions: z.array(z.string().min(1).max(128)).min(1).max(500) });

export interface Dc0DTO {
  /** Null: not connected, and nothing leaves the server. */
  connection: null | {
    url: string;
    /** The last characters of the key. */
    projectKey: string;
    materializerKey: string | null;
    renders: boolean;
    backups: boolean;
  };
  /** Renders and projects that wait to be sent, and those DC0 refused. */
  pending: number;
  failed: number;
  sentRenders: number;
  savedProjects: number;
  lastSentAt: string | null;
  /** Why the last attempt did not go through. */
  error: string | null;
  restore: null | { running: boolean; done: number; total: number; restored: number; error: string | null };
}

export interface Dc0BackupDTO {
  projectId: string;
  name: string;
  /** The project is still on this server: restoring makes a copy next to it. */
  exists: boolean;
  /** The newest first. */
  versions: { id: string; savedAt: string; nodes: number }[];
}
