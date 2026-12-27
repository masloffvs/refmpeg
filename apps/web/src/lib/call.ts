import type { Field } from '@remppeg/node-sdk';

const isFile = (field: Field) => field.kind !== 'string' && field.kind !== 'number';

/** A request for curl that fills every field of the project. */
export function curlExample(url: string, fields: readonly Field[]): string {
  if (fields.some(isFile)) {
    const extension = { video: 'mp4', audio: 'mp3', image: 'png' } as Record<string, string>;
    const parts = fields.map((field) =>
      isFile(field)
        ? `-F ${field.name}=@${field.name}.${extension[field.kind]}`
        : `-F ${field.name}=${field.kind === 'number' ? '1' : '"Текст"'}`,
    );
    return [`curl -X POST ${url}`, ...parts].join(' \\\n  ');
  }
  const body = Object.fromEntries(fields.map((field) => [field.name, field.kind === 'number' ? 1 : 'Текст']));
  return [`curl -X POST ${url}`, `-H "content-type: application/json"`, `-d '${JSON.stringify(body)}'`].join(' \\\n  ');
}

export function answerExample(fields: readonly Field[]): string {
  const outputs = Object.fromEntries(
    fields.map((field) => [
      field.name,
      isFile(field) ? { kind: field.kind, url: '…' } : { kind: field.kind, value: field.kind === 'number' ? 1 : '…' },
    ]),
  );
  return JSON.stringify({ status: 'completed', outputs }, null, 2);
}
