/** The editor of one actor: the name, the looks in words and the photos that show them. */
import { CHARACTER_VIEWS, type CharacterView } from '@remppeg/node-sdk';
import type { CharacterDTO, CharacterPhotoDTO } from '@remppeg/protocol';
import { useCallback, useEffect, useRef, useState } from 'react';
import { FIELD } from '../files/shared.tsx';
import { api, uploadFile } from '../lib/api.ts';
import { navigate } from '../lib/router.ts';
import { reportError } from '../store/ui.ts';
import { Button, cx, EmptyState, Icon, IconButton, LinearProgress } from '../ui/controls.tsx';
import { ConfirmDialog } from '../ui/overlays.tsx';
import { photoCount } from './photos.ts';

const VIEWS = Object.keys(CHARACTER_VIEWS) as CharacterView[];
const HINTS: Record<CharacterView, string> = {
  face: 'Крупно и при ровном свете: по этому фото узнают лицо',
  front: 'Прямо в камеру, по пояс',
  full: 'С головы до ног: рост, фигура, одежда',
  quarter: 'Поворот головы и плеч примерно на 45°',
  profile: 'Строго сбоку',
  back: 'Волосы и одежда сзади',
  other: 'Татуировки, украшения, любимые вещи',
};

/** What is still on its way to the storage. It outlives the page, so leaving it does not stop an upload. */
const sending = new Map<string, number>();

export function CharacterPage({ characterId }: { characterId: string }) {
  const [character, setCharacter] = useState<CharacterDTO | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [doomed, setDoomed] = useState(false);
  const [, setTick] = useState(0);
  /** Typed and not yet saved; the server is not asked to overwrite it meanwhile. */
  const unsaved = useRef<{ name?: string; description?: string }>({});
  const timer = useRef(0);

  const load = useCallback(
    () => api.character(characterId).then((next) => {
      setCharacter(next);
      setFailure(null);
      if (unsaved.current.name === undefined) setName(next.name);
      if (unsaved.current.description === undefined) setDescription(next.description);
    }, (error: Error) => setFailure(error.message)),
    [characterId],
  );
  useEffect(() => void load(), [load]);

  // A worker prepares the pictures; the page asks until it is done with all of them.
  const busy = !!character?.photos.some((photo) => photo.status === 'processing' || sending.has(photo.id));
  useEffect(() => {
    if (!busy) return;
    const every = setInterval(() => {
      setTick((tick) => tick + 1);
      void load();
    }, 1000);
    return () => clearInterval(every);
  }, [busy, load]);

  const save = useCallback(() => {
    clearTimeout(timer.current);
    const changes = unsaved.current;
    // A name cannot be empty: what stands on the server stays until there is a new one.
    const send = { ...changes, name: changes.name?.trim() || undefined };
    unsaved.current = {};
    if (send.name === undefined && send.description === undefined) return;
    api.updateCharacter(characterId, send).then(setCharacter, reportError);
  }, [characterId]);
  const type = (changes: { name?: string; description?: string }) => {
    Object.assign(unsaved.current, changes);
    clearTimeout(timer.current);
    timer.current = window.setTimeout(save, 700);
  };
  useEffect(() => save, [save]);

  const add = (view: CharacterView, files: Iterable<File>) => {
    for (const file of files) {
      void (async () => {
        let id: string | undefined;
        try {
          const photo = await api.createPhoto(characterId, file.name, file.size, view);
          id = photo.id;
          sending.set(id, 0);
          await load();
          await uploadFile(photo.uploadUrl, file, (percent) => {
            sending.set(photo.id, percent);
            setTick((tick) => tick + 1);
          });
          await api.completePhoto(id);
        } catch (error) {
          reportError(error);
          if (id) await api.deletePhoto(id).catch(() => {});
        } finally {
          if (id) sending.delete(id);
          await load();
        }
      })();
    }
  };
  const change = (request: Promise<CharacterDTO>) => void request.then(setCharacter, reportError);

  if (!character) {
    return (
      <main className="h-full px-6 py-10">
        {failure ? (
          <EmptyState icon="material-symbols:person-outline-rounded" title="Не удалось открыть персонажа" text={failure}>
            <Button variant="text" onClick={() => navigate('/characters')}>Все персонажи</Button>
          </EmptyState>
        ) : <p role="status" className="text-on-surface-variant">Загрузка…</p>}
      </main>
    );
  }

  return (
    <main className="h-full overflow-y-auto">
      <title>{`${character.name} — remppeg`}</title>
      <div className="mx-auto max-w-5xl px-6 py-10">
        <header className="flex items-center gap-3 pb-6">
          <IconButton icon="material-symbols:arrow-back-rounded" label="Все персонажи" onClick={() => navigate('/characters')} />
          <input
            value={name}
            maxLength={80}
            aria-label="Имя персонажа"
            placeholder="Имя персонажа"
            onChange={(event) => {
              setName(event.target.value);
              type({ name: event.target.value });
            }}
            onBlur={() => {
              save();
              if (!name.trim()) setName(character.name);
            }}
            className={cx(FIELD, 'grow text-title-lg')}
          />
          <IconButton icon="material-symbols:delete-outline-rounded" label="Удалить персонажа" onClick={() => setDoomed(true)} />
        </header>

        <label className="flex flex-col gap-2">
          <span className="text-title">Как выглядит</span>
          <textarea
            value={description}
            rows={5}
            maxLength={4000}
            placeholder="Возраст, телосложение, волосы, глаза, кожа, особые приметы, привычная одежда…"
            onChange={(event) => {
              setDescription(event.target.value);
              type({ description: event.target.value });
            }}
            onBlur={save}
            className={cx(FIELD, 'h-auto resize-y py-3')}
          />
        </label>

        <h2 className="pt-8 text-title">Фотографии</h2>
        <p className="pt-1 pb-4 text-on-surface-variant">
          {photoCount(character) === 0
            ? 'Нужно хотя бы одно фото. Лучше всего — лицо крупно, анфас и в полный рост.'
            : 'Модель берёт столько, сколько умеет принять: сначала лицо, потом анфас и полный рост.'}
        </p>
        <div className="grid gap-4 md:grid-cols-2">
          {VIEWS.map((view) => (
            <ViewSlot
              key={view}
              view={view}
              photos={character.photos.filter((photo) => photo.view === view)}
              onAdd={(files) => add(view, files)}
              onMove={(id, to) => change(api.movePhoto(id, to))}
              onRemove={(id) => change(api.deletePhoto(id))}
            />
          ))}
        </div>
      </div>
      {doomed && (
        <ConfirmDialog
          title={`Удалить «${character.name}»?`}
          text="Описание и фото будут удалены. Ноды с этим персонажем придётся переключить на другого."
          action="Удалить"
          onClose={() => setDoomed(false)}
          onConfirm={() => {
            unsaved.current = {};
            api.deleteCharacter(characterId).then(() => navigate('/characters'), reportError);
          }}
        />
      )}
    </main>
  );
}

function ViewSlot({ view, photos, onAdd, onMove, onRemove }: {
  view: CharacterView;
  photos: CharacterPhotoDTO[];
  onAdd(files: Iterable<File>): void;
  onMove(id: string, view: CharacterView): void;
  onRemove(id: string): void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  return (
    <section
      aria-label={CHARACTER_VIEWS[view]}
      onDragOver={(event) => {
        if (!event.dataTransfer.types.includes('Files')) return;
        event.preventDefault();
        setOver(true);
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false);
      }}
      onDrop={(event) => {
        event.preventDefault();
        setOver(false);
        onAdd([...event.dataTransfer.files].filter((file) => file.type.startsWith('image/')));
      }}
      className={cx('rounded-2xl bg-surface-container-low p-4', over && 'outline-2 outline-primary outline-dashed')}
    >
      <h3 className="text-label">{CHARACTER_VIEWS[view]}</h3>
      <p className="pt-0.5 pb-3 text-small text-on-surface-variant">{HINTS[view]}</p>
      <ul className="grid grid-cols-2 items-start gap-2 sm:grid-cols-[repeat(auto-fill,minmax(9rem,1fr))]">
        {photos.map((photo) => (
          <Photo key={photo.id} photo={photo} onMove={(to) => onMove(photo.id, to)} onRemove={() => onRemove(photo.id)} />
        ))}
        <li>
          <button
            type="button"
            aria-label={`Добавить фото: ${CHARACTER_VIEWS[view]}`}
            onClick={() => input.current?.click()}
            className="state-layer flex aspect-square w-full items-center justify-center rounded-xl border border-dashed border-outline-variant text-on-surface-variant"
          >
            <Icon name="material-symbols:add-a-photo-outline-rounded" size={28} />
          </button>
        </li>
      </ul>
      <input
        ref={input}
        type="file"
        accept="image/*"
        multiple
        hidden
        onChange={(event) => {
          onAdd([...(event.target.files ?? [])]);
          event.target.value = '';
        }}
      />
    </section>
  );
}

function Photo({ photo, onMove, onRemove }: {
  photo: CharacterPhotoDTO;
  onMove(view: CharacterView): void;
  onRemove(): void;
}) {
  const percent = sending.get(photo.id);
  return (
    <li className="flex flex-col gap-1">
      <div className="relative aspect-square overflow-hidden rounded-xl bg-surface-container">
        {photo.artifact && 'url' in photo.artifact ? (
          <a href={photo.artifact.url} target="_blank" rel="noreferrer">
            <img src={photo.artifact.thumbUrl ?? photo.artifact.url} alt={photo.name} loading="lazy" className="size-full object-cover" />
          </a>
        ) : (
          <div className="flex size-full flex-col items-center justify-center gap-2 p-2 text-center text-small">
            {photo.status === 'error' ? (
              <span role="alert" className="line-clamp-4 text-error" title={photo.error ?? undefined}>{photo.error}</span>
            ) : (
              <>
                <span role="status" className="text-on-surface-variant">
                  {photo.status === 'processing' ? 'Готовим…' : percent === undefined ? 'Не догрузилось' : 'Загрузка…'}
                </span>
                {(percent !== undefined || photo.status === 'processing') && (
                  <span className="w-full"><LinearProgress value={photo.status === 'processing' ? null : percent!} /></span>
                )}
              </>
            )}
          </div>
        )}
        <IconButton
          size="sm"
          icon="material-symbols:close-rounded"
          label={`Удалить фото ${photo.name}`}
          onClick={onRemove}
          className="absolute top-1 right-1 bg-surface/80"
        />
      </div>
      <select
        aria-label={`Ракурс фото ${photo.name}`}
        value={photo.view}
        onChange={(event) => onMove(event.target.value as CharacterView)}
        className="h-8 w-full min-w-0 rounded-lg bg-surface-container-highest px-2 text-small"
      >
        {VIEWS.map((view) => <option key={view} value={view}>{CHARACTER_VIEWS[view]}</option>)}
      </select>
    </li>
  );
}
