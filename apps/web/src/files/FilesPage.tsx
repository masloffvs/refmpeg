import type { MediaItemDTO } from '@remppeg/protocol';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '../lib/api.ts';
import { formatAgo, formatBytes, plural } from '../lib/format.ts';
import { notify, reportError } from '../store/ui.ts';
import { Button, cx, EmptyState, Icon, IconButton, LinearProgress } from '../ui/controls.tsx';
import { ConfirmDialog, Dialog } from '../ui/overlays.tsx';
import { Chip, FIELD, StoragePage } from './shared.tsx';

const ICONS = {
  video: 'material-symbols:movie-outline-rounded',
  audio: 'material-symbols:music-note-rounded',
  image: 'material-symbols:image-outline-rounded',
  other: 'material-symbols:draft-outline-rounded',
};
const PAGE = 100;

const SORTS = {
  new: (a: MediaItemDTO, b: MediaItemDTO) => b.createdAt.localeCompare(a.createdAt),
  old: (a: MediaItemDTO, b: MediaItemDTO) => a.createdAt.localeCompare(b.createdAt),
  big: (a: MediaItemDTO, b: MediaItemDTO) => b.size - a.size,
};

const files = (count: number) => plural(count, 'файл', 'файла', 'файлов');

export function FilesPage() {
  const [items, setItems] = useState<MediaItemDTO[] | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [source, setSource] = useState<'all' | MediaItemDTO['source']>('all');
  const [kind, setKind] = useState<'all' | MediaItemDTO['kind']>('all');
  const [sort, setSort] = useState<keyof typeof SORTS>('new');
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(PAGE);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [preview, setPreview] = useState<MediaItemDTO | null>(null);
  const [doomed, setDoomed] = useState<MediaItemDTO[] | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(
    () => api.media().then((list) => { setItems(list); setFailure(null); }, (error: Error) => setFailure(error.message)),
    [],
  );
  useEffect(() => void load(), [load]);

  const shown = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return (items ?? [])
      .filter((item) => (source === 'all' || item.source === source) && (kind === 'all' || item.kind === kind)
        && (!needle || `${item.name} ${item.projectName ?? ''}`.toLowerCase().includes(needle)))
      .sort(SORTS[sort]);
  }, [items, source, kind, sort, query]);

  // Only what is on the list counts: a filter never leaves something picked out of sight.
  const chosen = useMemo(() => shown.filter((item) => picked.has(item.id) && !item.busy), [shown, picked]);
  const total = (list: readonly MediaItemDTO[]) => formatBytes(list.reduce((sum, item) => sum + item.size, 0));

  const toggle = (id: string) => setPicked((old) => {
    const next = new Set(old);
    if (!next.delete(id)) next.add(id);
    return next;
  });

  const remove = (list: MediaItemDTO[]) => {
    setDoomed(null);
    setBusy(true);
    api
      .deleteMedia(list.map((item) => item.id))
      .then(({ count, bytes }) => notify(`Удалено: ${files(count)}, ${formatBytes(bytes)}`), reportError)
      .then(load)
      .finally(() => {
        setPicked(new Set());
        setBusy(false);
      });
  };
  const inUse = doomed?.filter((item) => item.used).length ?? 0;

  return (
    <StoragePage title="Файлы" note="Всё, что лежит на сервере: загрузки и то, что отрендерили ноды. Удалённое не вернуть, но результат ноды можно отрендерить заново.">
      <div className="flex flex-wrap items-center gap-2 pb-3">
        {([['all', 'Все'], ['upload', 'Загрузки'], ['render', 'Рендеры']] as const).map(([value, name]) => (
          <Chip key={value} active={source === value} onClick={() => setSource(value)}>{name}</Chip>
        ))}
        <select aria-label="Тип" value={kind} onChange={(event) => setKind(event.target.value as typeof kind)} className={FIELD}>
          <option value="all">Любой тип</option>
          <option value="video">Видео</option>
          <option value="audio">Аудио</option>
          <option value="image">Картинки</option>
        </select>
        <select aria-label="Порядок" value={sort} onChange={(event) => setSort(event.target.value as keyof typeof SORTS)} className={FIELD}>
          <option value="new">Сначала новые</option>
          <option value="old">Сначала старые</option>
          <option value="big">Сначала большие</option>
        </select>
        <input
          type="search"
          aria-label="Поиск по имени и проекту"
          placeholder="Имя или проект"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          className={cx(FIELD, 'min-w-40 grow')}
        />
      </div>

      {failure && <EmptyState icon="material-symbols:cloud-off-outline-rounded" title="Список не загрузился" text={failure} />}
      {!items && !failure && <LinearProgress value={null} />}
      {items && shown.length === 0 && <EmptyState icon="material-symbols:folder-open-outline-rounded" title="Пусто" text="Таких файлов нет." />}

      {shown.length > 0 && (
        <>
          <div className="sticky -top-10 z-10 flex min-h-14 flex-wrap items-center gap-3 bg-surface py-2">
            <label className="flex items-center gap-2 px-3">
              <input
                type="checkbox"
                className="size-4 accent-primary"
                checked={chosen.length > 0 && chosen.length === shown.filter((item) => !item.busy).length}
                onChange={(event) => setPicked(new Set(event.target.checked ? shown.filter((item) => !item.busy).map((item) => item.id) : []))}
              />
              <span className="text-label">Выбрать все</span>
            </label>
            <span className="grow text-small text-on-surface-variant">
              {chosen.length > 0 ? `Выбрано: ${files(chosen.length)}, ${total(chosen)}` : `${files(shown.length)}, ${total(shown)}`}
            </span>
            {chosen.length > 0 && (
              <Button variant="danger" icon="material-symbols:delete-outline-rounded" disabled={busy} onClick={() => setDoomed(chosen)}>
                Удалить
              </Button>
            )}
          </div>

          <ul className="flex flex-col gap-1">
            {shown.slice(0, limit).map((item) => (
              <li key={item.id} className={cx('flex items-center gap-3 rounded-2xl px-3 py-2', picked.has(item.id) ? 'bg-secondary-container/40' : 'bg-surface-container-low')}>
                <input
                  type="checkbox"
                  className="size-4 shrink-0 accent-primary"
                  aria-label={`Выбрать ${item.name}`}
                  checked={picked.has(item.id) && !item.busy}
                  disabled={item.busy}
                  onChange={() => toggle(item.id)}
                />
                <button
                  type="button"
                  aria-label={`Посмотреть ${item.name}`}
                  disabled={!item.url}
                  onClick={() => setPreview(item)}
                  className="flex h-12 w-20 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-surface-container-highest"
                >
                  {item.thumbUrl
                    ? <img src={item.thumbUrl} alt="" loading="lazy" className="size-full object-cover" />
                    : <Icon name={ICONS[item.kind]} size={22} className="text-outline" />}
                </button>
                <div className="min-w-0 grow">
                  <p className="truncate">{item.name}</p>
                  <p className="truncate text-small text-on-surface-variant">
                    {[
                      item.source === 'upload' ? 'Загрузка' : 'Рендер',
                      item.projectName,
                      formatAgo(item.createdAt),
                      item.disk && `диск ${item.disk}`,
                    ].filter(Boolean).join(' · ')}
                  </p>
                </div>
                {(item.busy || item.used) && (
                  <span className="shrink-0 rounded-md bg-surface-container-highest px-2 py-1 text-small text-on-surface-variant max-sm:hidden">
                    {item.busy ? 'идёт рендер' : item.source === 'upload' ? 'на холсте' : 'результат ноды'}
                  </span>
                )}
                <span className="w-20 shrink-0 text-right text-small tabular-nums">{formatBytes(item.size)}</span>
                {item.downloadUrl && (
                  <a href={item.downloadUrl} download aria-label={`Скачать ${item.name}`} title="Скачать" className="state-layer flex size-8 shrink-0 items-center justify-center rounded-full text-on-surface-variant">
                    <Icon name="material-symbols:download-rounded" size={18} />
                  </a>
                )}
                <IconButton size="sm" icon="material-symbols:delete-outline-rounded" label={`Удалить ${item.name}`} disabled={item.busy || busy} onClick={() => setDoomed([item])} />
              </li>
            ))}
          </ul>
          {shown.length > limit && (
            <div className="flex justify-center pt-4">
              <Button variant="tonal" onClick={() => setLimit(limit + PAGE)}>Показать ещё</Button>
            </div>
          )}
        </>
      )}

      {preview?.url && (
        <Dialog title={preview.name} wide onClose={() => setPreview(null)}>
          <div className="mt-4 flex justify-center">
            {preview.kind === 'image' && <img src={preview.url} alt="" className="max-h-[60vh] rounded-xl object-contain" />}
            {preview.kind === 'video' && <video src={preview.url} controls autoPlay className="max-h-[60vh] w-full rounded-xl bg-black" />}
            {preview.kind === 'audio' && <audio src={preview.url} controls autoPlay className="w-full" />}
            {preview.kind === 'other' && <p className="text-on-surface-variant">Этот файл не открыть в браузере.</p>}
          </div>
          <div className="mt-4 flex justify-end">
            <Button variant="text" onClick={() => setPreview(null)}>Закрыть</Button>
          </div>
        </Dialog>
      )}
      {doomed && (
        <ConfirmDialog
          title={`Удалить ${files(doomed.length)}?`}
          text={`Освободится ${total(doomed)}. Вернуть будет нельзя.${inUse ? ` Сейчас используются в проектах: ${inUse}. Загрузки пропадут из нод, а результаты придётся отрендерить заново.` : ''}`}
          action="Удалить"
          onConfirm={() => remove(doomed)}
          onClose={() => setDoomed(null)}
        />
      )}
    </StoragePage>
  );
}
