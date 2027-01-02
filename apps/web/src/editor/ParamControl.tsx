import type { Field, MediaKind, ParamControl as Spec, ParamDef, ScenePoint, SelectOption } from '@remppeg/node-sdk';
import { useId, useRef, useState, type CSSProperties } from 'react';
import { formatNumber, formatTimecode, parseTimecode } from '../lib/format.ts';
import { navigate } from '../lib/router.ts';
import { providerOf, useEditor } from '../store/editor.ts';
import { upload } from '../store/session.ts';
import { cx, Icon, Switch } from '../ui/controls.tsx';
import { EqualizerControl } from './EqualizerControl.tsx';
import { FieldsControl } from './FieldsControl.tsx';
import { FrameSampler } from './Preview.tsx';
import { PointControl } from './PointControl.tsx';
import { SceneControl } from './SceneControl.tsx';

const FIELD =
  'rounded-xl bg-surface-container-highest px-3 text-on-surface outline-none ring-outline-variant ' +
  'focus:ring-2 focus:ring-primary aria-invalid:ring-2 aria-invalid:ring-error disabled:opacity-50';

interface ControlProps {
  nodeId?: string;
  param: ParamDef;
  value: unknown;
  /** Driven by an edge: shown, but not editable. */
  linked: boolean;
  onChange(value: unknown): void;
}

/** Renders whatever `defineNode` declared; there is no per-node UI code anywhere. */
export function ParamControl({ nodeId, param, value, linked, onChange }: ControlProps) {
  const id = useId();
  const { control } = param;
  const checked = linked ? null : param.schema.safeParse(value);
  const error = checked && !checked.success ? checked.error.issues[0]?.message : undefined;
  const inline = control.type === 'boolean';
  const compact = inline || control.type === 'number' || control.type === 'timecode' || control.type === 'color';

  return (
    <div className="flex flex-col gap-1">
      <div className={cx('flex gap-3', compact ? 'min-h-9 items-center justify-between' : 'flex-col gap-1.5')}>
        <label htmlFor={id} className="text-label text-on-surface-variant">{param.label}</label>
        {linked ? (
          <span className="flex items-center gap-1.5 text-small text-on-surface-variant">
            <Icon name="material-symbols:link-rounded" size={16} />
            Управляется связью
          </span>
        ) : (
          <Control id={id} nodeId={nodeId ?? null} param={param} value={value} invalid={!!error} onChange={onChange} />
        )}
      </div>
      {nodeId && !linked && control.type === 'color' && control.sampleFrom && (
        <InputSampler nodeId={nodeId} input={control.sampleFrom} onPick={onChange} />
      )}
      {!linked && control.type === 'number' && control.slider && (
        <input
          type="range"
          aria-label={param.label}
          className="slider nodrag"
          min={control.min}
          max={control.max}
          step={control.step}
          value={Number(value)}
          style={{
            '--fill': `${((Number(value) - control.min!) / (control.max! - control.min!)) * 100}%`,
          } as CSSProperties}
          onChange={(event) => onChange(event.target.valueAsNumber)}
          onDoubleClick={() => onChange(param.default)}
        />
      )}
      {error && control.type !== 'asset' && <p className="text-small text-error">{error}</p>}
      {param.description && <p className="text-small text-outline">{param.description}</p>}
    </div>
  );
}

function InputSampler({ nodeId, input, onPick }: {
  nodeId: string;
  input: string;
  onPick(color: string): void;
}) {
  const source = useEditor(({ edges, states }) => {
    const edge = edges.find((edge) => edge.target === nodeId && edge.targetHandle === `in:${input}`);
    if (!edge?.sourceHandle) return;
    return states[edge.source]?.outputs?.[edge.sourceHandle.slice('out:'.length)];
  });
  const [open, setOpen] = useState(false);
  if (source?.kind !== 'video') return null;
  const url = source.previewUrl ?? source.url;
  if (!url) return null;
  return (
    <div className="flex flex-col gap-1">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="state-layer flex h-8 items-center justify-center gap-2 rounded-full bg-secondary-container text-label text-on-secondary-container"
      >
        <Icon name="material-symbols:colorize-rounded" size={18} />
        Пипетка по кадру
        <Icon name={open ? 'material-symbols:expand-less-rounded' : 'material-symbols:expand-more-rounded'} size={18} />
      </button>
      {open && <FrameSampler key={source.hash} src={url} onPick={onPick} />}
    </div>
  );
}

function Control({ id, nodeId, param, value, invalid, onChange }: {
  id: string;
  nodeId: string | null;
  param: ParamDef;
  value: unknown;
  invalid: boolean;
  onChange(value: unknown): void;
}) {
  const { control } = param;
  switch (control.type) {
    case 'number':
      return (
        <span className="flex items-center gap-2">
          <DraftInput<number>
            id={id}
            value={value === null ? null : Number(value)}
            invalid={invalid}
            format={formatNumber}
            parse={(text) => {
              const parsed = Number(text.replace(',', '.'));
              return text.trim() === '' || Number.isNaN(parsed) ? null : parsed;
            }}
            {...(control.nullable ? { onClear: () => onChange(null) } : {})}
            step={control.step}
            onChange={onChange}
            className="w-24"
          />
          {control.unit && <span className="min-w-5 text-small text-outline">{control.unit}</span>}
        </span>
      );
    case 'timecode':
      return (
        <DraftInput<number>
          id={id}
          value={Number(value)}
          invalid={invalid}
          format={(seconds) => formatTimecode(seconds)}
          parse={parseTimecode}
          step={0.1}
          onChange={onChange}
          className="w-32"
        />
      );
    case 'fields':
      return <FieldsControl value={value as Field[]} onChange={onChange} />;
    case 'point':
      return <PointControl nodeId={nodeId} sampleFrom={control.sampleFrom} partner={control.partner} value={value as ScenePoint} onChange={onChange} />;
    case 'scene':
      return <SceneControl nodeId={nodeId} sources={control.sources} value={value as ScenePoint[]} onChange={onChange} />;
    case 'equalizer':
      return <EqualizerControl id={id} label={param.label} control={control} value={value as number[]} onChange={onChange} />;
    case 'boolean':
      return <Switch label={param.label} checked={Boolean(value)} onChange={onChange} />;
    case 'select':
      return <SelectControl id={id} nodeId={nodeId} label={param.label} control={control} value={String(value)} onChange={onChange} />;
    case 'character':
      return <CharacterSelect id={id} value={value as string | null} onChange={onChange} />;
    case 'text':
      return control.multiline ? (
        <textarea
          id={id}
          rows={3}
          value={String(value)}
          placeholder={control.placeholder}
          aria-invalid={invalid}
          onChange={(event) => onChange(event.target.value)}
          className={cx(FIELD, 'nodrag nowheel w-full resize-none py-2')}
        />
      ) : (
        <input
          id={id}
          type="text"
          value={String(value)}
          placeholder={control.placeholder}
          aria-invalid={invalid}
          onChange={(event) => onChange(event.target.value)}
          className={cx(FIELD, 'nodrag h-10 w-full')}
        />
      );
    case 'color':
      return (
        <span className="flex items-center gap-2">
          <DraftInput<string>
            id={id}
            value={String(value)}
            invalid={invalid}
            format={(color) => color.toUpperCase()}
            parse={(text) => {
              const hex = `#${text.trim().replace(/^#/, '')}`;
              return /^#[0-9a-f]{6}$/i.test(hex) ? hex.toUpperCase() : null;
            }}
            onChange={onChange}
            className="w-24"
          />
          <input
            type="color"
            aria-label={`${param.label}: палитра`}
            value={String(value)}
            onChange={(event) => onChange(event.target.value.toUpperCase())}
            className="nodrag size-9 cursor-pointer appearance-none overflow-hidden rounded-full border-2 border-outline-variant bg-transparent p-0 [&::-moz-color-swatch]:border-0 [&::-webkit-color-swatch]:border-0 [&::-webkit-color-swatch-wrapper]:p-0"
          />
        </span>
      );
    case 'asset':
      return <AssetSelect id={id} accept={control.accept} value={value as string | null} onChange={onChange} />;
    case 'account':
      return (
        <AccountSelect
          id={id} nodeId={nodeId} provider={control.provider} optional={control.optional ?? false}
          value={value as string | null} onChange={onChange}
        />
      );
  }
}

function SelectControl({ id, nodeId, label, control, value: stored, onChange }: {
  id: string;
  nodeId: string | null;
  label: string;
  control: Extract<Spec, { type: 'select' }>;
  value: string;
  onChange(value: string): void;
}) {
  // Some lists offer only what goes with the choice made in another parameter.
  const group = useEditor((state) => (control.filterBy ? providerOf(state, nodeId, { from: control.filterBy }) : null));
  const options = group === null ? control.options : control.options.filter((option) => option.when === group);
  // What is left from another choice counts as the first option, as it does on the server.
  const value = group === null || options.some((option) => option.value === stored) ? stored : (options[0]?.value ?? stored);
  // A list too long to scroll through is searched instead.
  if (options.length > 30) {
    return <SearchSelect id={id} label={label} options={options} value={value} onChange={onChange} />;
  }
  if (options.length <= 3 && group === null) {
    return (
      <div id={id} role="radiogroup" aria-label={label} className="nodrag flex gap-0.5">
        {options.map((option) => (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={option.value === value}
            onClick={() => onChange(option.value)}
            className={cx(
              'state-layer h-9 grow rounded-lg px-3 text-label first:rounded-l-2xl last:rounded-r-2xl',
              option.value === value
                ? 'bg-secondary-container text-on-secondary-container'
                : 'bg-surface-container-highest text-on-surface-variant',
            )}
          >
            {option.label}
          </button>
        ))}
      </div>
    );
  }
  return (
    <span className="relative">
      <select
        id={id}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className={cx(FIELD, 'nodrag h-10 w-full appearance-none pr-9')}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>{option.label}</option>
        ))}
      </select>
      <Icon
        name="material-symbols:keyboard-arrow-down-rounded"
        className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-on-surface-variant"
      />
    </span>
  );
}

/** A character of the character editor, with the photos it is drawn from. */
function CharacterSelect({ id, value, onChange }: { id: string; value: string | null; onChange(value: string | null): void }) {
  const characters = useEditor((state) => state.characters);
  const chosen = characters.find((character) => character.id === value);
  const photos = chosen?.photos.flatMap((photo) => (photo.artifact?.thumbUrl ? [{ id: photo.id, url: photo.artifact.thumbUrl }] : [])) ?? [];
  return (
    <div className="nodrag flex flex-col gap-2">
      <div className="flex items-center gap-2">
        <span className="relative min-w-0 grow">
          <select
            id={id}
            value={value ?? ''}
            onChange={(event) => onChange(event.target.value || null)}
            className={cx(FIELD, 'h-10 w-full appearance-none truncate pr-9')}
          >
            <option value="">{characters.length > 0 ? 'Не выбран' : 'Сначала создайте персонажа'}</option>
            {value !== null && !chosen && <option value={value}>Удалённый персонаж</option>}
            {characters.map((character) => (
              <option key={character.id} value={character.id}>{character.name}</option>
            ))}
          </select>
          <Icon
            name="material-symbols:keyboard-arrow-down-rounded"
            className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-on-surface-variant"
          />
        </span>
        <button
          type="button"
          title="Редактор персонажей"
          aria-label="Редактор персонажей"
          onClick={() => navigate(chosen ? `/characters/${chosen.id}` : '/characters')}
          className="state-layer flex size-10 shrink-0 items-center justify-center rounded-full bg-secondary-container text-on-secondary-container"
        >
          <Icon name="material-symbols:person-edit-outline-rounded" />
        </button>
      </div>
      {photos.length > 0 && (
        <div className="grid grid-cols-4 gap-1 overflow-hidden rounded-xl">
          {photos.slice(0, 4).map((photo) => (
            <img key={photo.id} src={photo.url} alt="" draggable={false} className="aspect-square size-full object-cover" />
          ))}
        </div>
      )}
      {chosen && photos.length === 0 && <p className="text-small text-error">У персонажа нет готовых фотографий</p>}
    </div>
  );
}

/** A field that is typed into to narrow the list below it. */
function SearchSelect({ id, label, options, value, onChange }: {
  id: string;
  label: string;
  options: readonly SelectOption[];
  value: string;
  onChange: (value: string) => void;
}) {
  const [query, setQuery] = useState<string | null>(null);
  const [active, setActive] = useState(0);
  const open = query !== null;
  const current = options.find((option) => option.value === value)?.label ?? value;
  const wanted = (query ?? '').trim().toLocaleLowerCase();
  const found = options.filter((option) => `${option.label} ${option.search ?? ''}`.toLocaleLowerCase().includes(wanted));
  const list = `${id}-list`;
  const choose = (option: SelectOption | undefined) => {
    if (option) onChange(option.value);
    setQuery(null);
  };

  return (
    <span className="relative block">
      <input
        id={id}
        type="text"
        role="combobox"
        aria-expanded={open}
        aria-controls={list}
        autoComplete="off"
        value={query ?? current}
        placeholder={current}
        onFocus={() => {
          setQuery('');
          setActive(0);
        }}
        onBlur={() => setQuery(null)}
        onChange={(event) => {
          setQuery(event.target.value);
          setActive(0);
        }}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            const step = event.key === 'ArrowDown' ? 1 : -1;
            const next = Math.min(found.length - 1, Math.max(0, active + step));
            setActive(next);
            document.getElementById(`${list}-${next}`)?.scrollIntoView({ block: 'nearest' });
          } else if (event.key === 'Enter') {
            choose(found[active]);
            event.currentTarget.blur();
          } else if (event.key === 'Escape') {
            event.stopPropagation();
            event.currentTarget.blur();
          }
        }}
        className={cx(FIELD, 'nodrag h-10 w-full pr-9')}
      />
      <Icon
        name="material-symbols:search-rounded"
        className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-on-surface-variant"
      />
      {open && (
        <ul
          id={list}
          role="listbox"
          aria-label={label}
          // Pressing inside the list must not take the focus away from the field, which closes it.
          onMouseDown={(event) => event.preventDefault()}
          className="nodrag nowheel absolute top-11 right-0 left-0 z-20 max-h-56 overflow-y-auto rounded-xl bg-surface-container-highest py-1 shadow-lg"
        >
          {found.map((option, i) => (
            <li
              key={option.value}
              id={`${list}-${i}`}
              role="option"
              aria-selected={option.value === value}
              onClick={() => {
                choose(option);
                (document.activeElement as HTMLElement | null)?.blur();
              }}
              onMouseEnter={() => setActive(i)}
              className={cx(
                'cursor-pointer px-3 py-1.5 text-body',
                i === active && 'bg-secondary-container text-on-secondary-container',
                option.value === value && 'font-medium',
              )}
            >
              {option.label}
            </li>
          ))}
          {found.length === 0 && <li className="px-3 py-1.5 text-body text-on-surface-variant">Ничего не нашлось</li>}
        </ul>
      )}
    </span>
  );
}

/** Keeps half-typed text local and commits it once it parses. */
function DraftInput<T extends number | string>({ id, value, invalid, format, parse, step, onChange, onClear, className }: {
  id: string;
  /** Null: left to somebody else, see `onClear`. */
  value: T | null;
  invalid: boolean;
  format(value: T): string;
  parse(text: string): T | null;
  /** Enables the arrow keys; Shift multiplies by ten. */
  step?: number;
  onChange(value: T): void;
  /** Makes an empty field a value of its own. */
  onClear?: () => void;
  className?: string;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    if (draft === null) return;
    const parsed = parse(draft);
    if (onClear && draft.trim() === '' && value !== null) onClear();
    if (parsed !== null && parsed !== value) onChange(parsed);
    setDraft(null);
  };
  return (
    <input
      id={id}
      type="text"
      inputMode={step === undefined ? 'text' : 'decimal'}
      spellCheck={false}
      autoComplete="off"
      value={draft ?? (value === null ? '' : format(value))}
      placeholder={onClear ? 'Авто' : undefined}
      aria-invalid={invalid || (draft !== null && parse(draft) === null && !(onClear && draft.trim() === ''))}
      onFocus={(event) => event.target.select()}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === 'Enter') commit();
        if (event.key === 'Escape') setDraft(null);
        if (step === undefined || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return;
        event.preventDefault();
        const base = Number((draft === null ? null : parse(draft)) ?? value ?? 0);
        const delta = step * (event.shiftKey ? 10 : 1) * (event.key === 'ArrowUp' ? 1 : -1);
        setDraft(null);
        onChange(Number((base + delta).toFixed(6)) as T);
      }}
      className={cx(FIELD, 'nodrag h-9 text-right font-mono text-small', className)}
    />
  );
}

const ACCEPT: Record<MediaKind, string> = {
  video: 'video/*,.mkv,image/gif',
  audio: 'audio/*',
  image: 'image/*',
};

/** Whose budget pays. Accounts live on the page with the keys. */
function AccountSelect({ id, nodeId, provider: source, optional, value, onChange }: {
  id: string;
  nodeId: string | null;
  provider: string | { from: string };
  optional: boolean;
  value: string | null;
  onChange(value: string | null): void;
}) {
  // A node that can ask several services names the one in use in another of its parameters.
  const provider = useEditor((state) => providerOf(state, nodeId, source));
  const accounts = useEditor((state) => state.accounts).filter((account) => account.provider === provider);
  const missing = value !== null && !accounts.some((account) => account.id === value);
  return (
    <div className="nodrag flex items-center gap-2">
      <span className="relative min-w-0 grow">
        <select
          id={id}
          value={value ?? ''}
          onChange={(event) => onChange(event.target.value || null)}
          className={cx(FIELD, 'h-10 w-full appearance-none truncate pr-9')}
        >
          <option value="">{optional ? 'Без аккаунта' : accounts.length > 0 ? 'Не выбран' : 'Сначала добавьте ключ'}</option>
          {missing && <option value={value}>Удалённый аккаунт</option>}
          {accounts.map((account) => (
            <option key={account.id} value={account.id}>
              {account.name}{account.keys.length === 0 ? ' (нет ключей)' : ''}
            </option>
          ))}
        </select>
        <Icon
          name="material-symbols:keyboard-arrow-down-rounded"
          className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-on-surface-variant"
        />
      </span>
      <button
        type="button"
        title="Ключи и аккаунты"
        aria-label="Ключи и аккаунты"
        onClick={() => navigate('/keys')}
        className="state-layer flex size-10 shrink-0 items-center justify-center rounded-full bg-secondary-container text-on-secondary-container"
      >
        <Icon name="material-symbols:key-outline-rounded" />
      </button>
    </div>
  );
}

function AssetSelect({ id, accept, value, onChange }: {
  id: string;
  accept: MediaKind;
  value: string | null;
  onChange(value: string | null): void;
}) {
  const assets = useEditor((state) => state.assets);
  const picker = useRef<HTMLInputElement>(null);
  const suitable = Object.values(assets).filter((asset) => asset.kind === accept || asset.id === value);
  return (
    <div className="nodrag flex items-center gap-2">
      <span className="relative min-w-0 grow">
        <select
          id={id}
          value={value ?? ''}
          onChange={(event) => onChange(event.target.value || null)}
          className={cx(FIELD, 'h-10 w-full appearance-none truncate pr-9')}
        >
          <option value="">Не выбран</option>
          {suitable.map((asset) => (
            <option key={asset.id} value={asset.id}>{asset.name}</option>
          ))}
        </select>
        <Icon
          name="material-symbols:keyboard-arrow-down-rounded"
          className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-on-surface-variant"
        />
      </span>
      <button
        type="button"
        title="Загрузить файл"
        aria-label="Загрузить файл"
        onClick={() => picker.current?.click()}
        className="state-layer flex size-10 shrink-0 items-center justify-center rounded-full bg-secondary-container text-on-secondary-container"
      >
        <Icon name="material-symbols:upload-rounded" />
      </button>
      <input
        ref={picker}
        type="file"
        hidden
        accept={ACCEPT[accept]}
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file) void upload(file, onChange);
        }}
      />
    </div>
  );
}
