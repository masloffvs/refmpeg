import { z } from 'zod';

/** Params every Remotion node has, and the object the ecosystem passes its own things in. */
const RESERVED = ['width', 'height', 'fps', 'duration', 'remppeg', 'account', 'key', 'ref', 'children'];

const label = z.string().max(60).optional();
const name = z
  .string()
  .regex(/^[a-zA-Z][a-zA-Z0-9_]{0,39}$/, 'имя — латиница, цифры и _, начинается с буквы')
  .refine((value) => !RESERVED.includes(value), 'это имя занято');

const input = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('string'), label, default: z.string().max(20_000).default(''), multiline: z.boolean().default(false) }),
  z.strictObject({
    type: z.literal('number'), label, default: z.number().default(0),
    min: z.number().optional(), max: z.number().optional(), step: z.number().positive().optional(),
  }),
  z.strictObject({ type: z.literal('boolean'), label, default: z.boolean().default(false) }),
  z.strictObject({ type: z.literal('color'), label, default: z.string().regex(/^#[0-9a-fA-F]{6}$/, 'цвет в формате #RRGGBB').default('#ffffff') }),
  z.strictObject({ type: z.literal('select'), label, options: z.array(z.string().min(1).max(100)).min(1).max(50), default: z.string().optional() }),
  z.strictObject({ type: z.enum(['video', 'audio', 'image']), label, required: z.boolean().default(false) }),
]);

const output = z.strictObject({
  type: z.enum(['video', 'image', 'audio']),
  label,
  composition: z.string().max(100).optional(),
  transparent: z.boolean().default(false),
  /** The frame a still picture is taken from. */
  frame: z.number().int().min(0).optional(),
});

/** `remppeg.json` at the root of an uploaded project. */
export const projectSchema = z
  .strictObject({
    name: z.string().regex(/^[a-z][a-z0-9-]{0,39}$/, 'латиница в нижнем регистре, цифры и дефис'),
    title: z.string().min(1).max(60),
    description: z.string().max(500).default(''),
    entry: z.string().max(200).default('src/index.ts'),
    composition: z.string().max(100).default('Main'),
    inputs: z.record(name, input).default({}),
    outputs: z
      .record(name, output)
      .refine((outputs) => Object.keys(outputs).length > 0, 'нужен хотя бы один выход')
      .default({ video: { type: 'video', transparent: false } }),
    size: z.strictObject({ from: z.string().optional() }).default({}),
  })
  .superRefine((project, ctx) => {
    for (const [key, field] of Object.entries(project.inputs)) {
      if (field.type === 'select' && field.default !== undefined && !field.options.includes(field.default)) {
        ctx.addIssue({ code: 'custom', path: ['inputs', key, 'default'], message: 'значения по умолчанию нет среди options' });
      }
    }
    const source = project.size.from === undefined ? undefined : project.inputs[project.size.from];
    if (project.size.from !== undefined && source?.type !== 'video' && source?.type !== 'image') {
      ctx.addIssue({ code: 'custom', path: ['size', 'from'], message: 'нужно имя входа типа video или image' });
    }
  });

export type ProjectFile = z.infer<typeof projectSchema>;

/** A stored project: what its file says, plus which archive it came with. */
export interface RemotionManifest extends ProjectFile {
  /** Type of the node: `remotion:lower-third`. */
  type: string;
  provider: 'remotion';
  /** SHA-256 of the archive. */
  archive: string;
  /** Names as the file lists them: the database reorders the keys of an object. */
  order: { inputs: string[]; outputs: string[] };
}

export function readProject(raw: unknown, archive: string, compositions: readonly string[]): RemotionManifest | string {
  const parsed = projectSchema.safeParse(raw);
  if (!parsed.success) {
    // A refused name says why only in the issues of the key itself.
    const issues = parsed.error.issues.map((issue) =>
      `${issue.path.join('.') || 'remppeg.json'}: ${issue.code === 'invalid_key' ? issue.issues[0]!.message : issue.message}`);
    return `remppeg.json не подходит:\n${issues.slice(0, 8).join('\n')}`;
  }
  const project = parsed.data;
  const missing = Object.values(project.outputs)
    .map((field) => field.composition ?? project.composition)
    .find((id) => !compositions.includes(id));
  if (missing) return `В проекте нет композиции «${missing}». Есть: ${compositions.join(', ') || 'ни одной'}`;
  const order = { inputs: Object.keys(project.inputs), outputs: Object.keys(project.outputs) };
  return { ...project, type: `remotion:${project.name}`, provider: 'remotion', archive, order };
}
