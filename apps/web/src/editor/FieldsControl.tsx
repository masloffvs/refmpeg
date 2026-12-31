import { FIELD_KINDS, fieldSchema, MAX_FIELDS, type Field } from '@remppeg/node-sdk';
import { notify } from '../store/ui.ts';
import { Button, IconButton } from '../ui/controls.tsx';
import { KIND } from './kinds.ts';

const BOX = 'rounded-xl bg-surface-container-highest px-3 h-9 text-on-surface outline-none focus:ring-2 focus:ring-primary';

/** The fields of an Input Request or an Output Response: every row is a port. */
export function FieldsControl({ value, onChange }: { value: Field[]; onChange(fields: Field[]): void }) {
  const set = (at: number, field: Field) => onChange(value.map((other, i) => (i === at ? field : other)));
  const rename = (at: number, input: HTMLInputElement) => {
    const name = input.value.trim();
    const current = value[at]!;
    if (name === current.name) return;
    const checked = fieldSchema.shape.name.safeParse(name);
    const taken = value.some((field) => field.name === name);
    if (checked.success && !taken) return set(at, { ...current, name });
    input.value = current.name;
    notify(taken ? `Поле «${name}» уже есть` : checked.error!.issues[0]!.message, { tone: 'error' });
  };
  const add = () => {
    let number = value.length + 1;
    while (value.some((field) => field.name === `field${number}`)) number += 1;
    onChange([...value, { name: `field${number}`, kind: 'video' }]);
  };
  return (
    <div className="flex flex-col gap-2">
      {value.map((field, at) => (
        <div key={field.name} className="flex items-center gap-2">
          <input
            aria-label="Имя поля"
            defaultValue={field.name}
            spellCheck={false}
            maxLength={32}
            onBlur={(event) => rename(at, event.target)}
            onKeyDown={(event) => event.key === 'Enter' && event.currentTarget.blur()}
            className={`nodrag min-w-0 grow font-mono ${BOX}`}
          />
          <select
            aria-label={`Тип поля ${field.name}`}
            value={field.kind}
            onChange={(event) => set(at, { ...field, kind: event.target.value as Field['kind'] })}
            className={`nodrag ${BOX}`}
          >
            {FIELD_KINDS.map((kind) => (
              <option key={kind} value={kind}>{KIND[kind].label}</option>
            ))}
          </select>
          <IconButton
            size="sm"
            icon="material-symbols:close-rounded"
            label={`Удалить поле ${field.name}`}
            onClick={() => onChange(value.filter((_, i) => i !== at))}
          />
        </div>
      ))}
      <Button variant="tonal" icon="material-symbols:add-rounded" disabled={value.length >= MAX_FIELDS} onClick={add}>
        Добавить поле
      </Button>
    </div>
  );
}
