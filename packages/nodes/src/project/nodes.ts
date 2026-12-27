import { defineNode, Param, Port, type AnyNodeDefinition, type Field, type ParamDef, type PortKind } from '@remppeg/node-sdk';

/**
 * The doors of a project. "Input Request" says what it is given, "Output Response" what it gives
 * back, and between them the project is a function: another project calls it as a node, and
 * the outside world calls it over HTTP. Their ports are the fields written into them.
 */

export const INPUT_TYPE = 'project.input';
export const OUTPUT_TYPE = 'project.output';
export const CALL_PREFIX = 'project:';

export const testParam = (field: string) => `test_${field}`;

/** Fields of a stored node; anything half-typed gives no ports rather than an error. */
export function fieldsOf(params: Readonly<Record<string, unknown>> | undefined): Field[] {
  const parsed = Param.fields({ label: 'Поля' }).schema.safeParse(params?.fields ?? []);
  return parsed.success ? parsed.data : [];
}

const port = (kind: PortKind, label: string, optional = false) => Port[kind]({ label, optional });

/** Shaped definitions are asked for on every render of the canvas. */
function shaped(build: (fields: Field[]) => AnyNodeDefinition) {
  const known = new Map<string, AnyNodeDefinition>();
  return (params: Readonly<Record<string, unknown>>) => {
    const fields = fieldsOf(params);
    const key = fields.map((field) => `${field.name}:${field.kind}`).join(',');
    let found = known.get(key);
    if (!found) {
      if (known.size > 500) known.clear();
      known.set(key, (found = build(fields)));
    }
    return found;
  };
}

/** The value a field has when the project is run by hand, to try it. */
function testValue({ name, kind }: Field) {
  const label = `Пробное значение: ${name}`;
  if (kind === 'string') return Param.text({ label, default: '', multiline: true });
  if (kind === 'number') return Param.number({ label, default: 0, step: 1 });
  return Param.asset({ label, accept: kind });
}

function inputNode(fields: Field[]): AnyNodeDefinition {
  return defineNode({
    id: INPUT_TYPE,
    runtime: 'inline',
    meta: {
      title: 'Input Request',
      category: 'project',
      icon: 'material-symbols:login-rounded',
      description: 'То, что проект получает снаружи: из другого проекта или из HTTP-запроса. Пробные значения нужны, чтобы проверить проект здесь',
    },
    inputs: {},
    outputs: Object.fromEntries(fields.map((field) => [field.name, port(field.kind, field.name)])),
    params: {
      fields: Param.fields({ label: 'Поля запроса' }),
      ...Object.fromEntries(fields.map((field) => [testParam(field.name), testValue(field)])),
    },
    processing: ({ params }) => {
      const values = params as unknown as Record<string, { path: string } | string | number>;
      return Object.fromEntries(
        fields.map(({ name }) => {
          const value = values[testParam(name)]!;
          return [name, typeof value === 'object' ? value.path : value];
        }),
      ) as never;
    },
  }) as unknown as AnyNodeDefinition;
}

function outputNode(fields: Field[]): AnyNodeDefinition {
  return defineNode({
    id: OUTPUT_TYPE,
    runtime: 'inline',
    meta: {
      title: 'Output Response',
      category: 'project',
      icon: 'material-symbols:logout-rounded',
      description: 'То, что проект отдаёт: проекту, который его вызвал, или ответом на HTTP-запрос',
    },
    inputs: Object.fromEntries(fields.map((field) => [field.name, port(field.kind, field.name)])),
    // Not drawn on the canvas: they are what the calling project links to.
    outputs: Object.fromEntries(fields.map((field) => [field.name, port(field.kind, field.name)])),
    params: { fields: Param.fields({ label: 'Поля ответа' }) },
    validate: () => (fields.length === 0 ? 'Добавьте хотя бы одно поле ответа' : null),
    processing: ({ inputs }) =>
      Object.fromEntries(
        Object.entries(inputs as unknown as Record<string, { path: string } | string | number>).map(
          ([name, value]) => [name, typeof value === 'object' ? value.path : value],
        ),
      ) as never,
  }) as unknown as AnyNodeDefinition;
}

const shapedInput = shaped(inputNode);
const shapedOutput = shaped(outputNode);
export const InputRequestNode: AnyNodeDefinition = { ...inputNode([]), shape: shapedInput };
export const OutputResponseNode: AnyNodeDefinition = { ...outputNode([]), shape: shapedOutput };

/** What a project offers to whoever calls it. */
export interface Callable {
  projectId: string;
  name: string;
  inputs: Field[];
  outputs: Field[];
}

/** A value the caller may type in or link; left empty, the called project uses its own. */
const argument = ({ name, kind }: Field): ParamDef =>
  kind === 'number'
    ? Param.optionalNumber({ label: name, connectable: true, step: 1 })
    : Param.text({ label: name, default: '', multiline: true, connectable: true });

/** A project as a node of another one. The planner unfolds it into the nodes of that project. */
export function defineCallable({ projectId, name, inputs, outputs }: Callable): AnyNodeDefinition {
  return defineNode({
    id: `${CALL_PREFIX}${projectId}`,
    meta: {
      title: name,
      category: 'project',
      icon: 'material-symbols:account-tree-outline-rounded',
      description: 'Другой ваш проект целиком. Что не подключено и не заполнено, берётся из его пробных значений',
    },
    inputs: Object.fromEntries(
      inputs
        .filter((field) => field.kind !== 'number' && field.kind !== 'string')
        .map((field) => [field.name, port(field.kind, field.name, true)]),
    ),
    outputs: Object.fromEntries(outputs.map((field) => [field.name, port(field.kind, field.name)])),
    params: Object.fromEntries(
      inputs.filter((field) => field.kind === 'number' || field.kind === 'string').map((field) => [field.name, argument(field)]),
    ),
    processing: () => {
      throw new Error('A called project is unfolded by the planner and never runs by itself');
    },
  }) as unknown as AnyNodeDefinition;
}
