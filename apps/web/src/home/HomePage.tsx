import type { ProjectSummaryDTO } from '@remppeg/protocol';
import { useEffect, useRef, useState } from 'react';
import { api } from '../lib/api.ts';
import { formatAgo, plural } from '../lib/format.ts';
import { navigate } from '../lib/router.ts';
import { notify, reportError } from '../store/ui.ts';
import { Button, cx, EmptyState, Icon, IconButton } from '../ui/controls.tsx';
import { ConfirmDialog } from '../ui/overlays.tsx';
import { Artwork, EmptyCanvas } from './Artwork.tsx';
import { starterGraph, starters, type Starter } from './starters.ts';
import { Link } from './Workspace.tsx';

function usePreference<T>(name: string, initial: T) {
  const key = `remppeg.home.${name}`;
  const [value, setValue] = useState<T>(() => {
    try {
      const stored: unknown = JSON.parse(localStorage.getItem(key) ?? 'null');
      if (Array.isArray(initial) ? Array.isArray(stored) : typeof stored === typeof initial) return stored as T;
    } catch { /* Storage may be disabled. */ }
    return initial;
  });
  const update = (next: T) => {
    setValue(next);
    try { localStorage.setItem(key, JSON.stringify(next)); } catch { /* Keep it in memory. */ }
  };
  return [value, update] as const;
}

export function HomePage({ favorites }: { favorites: boolean }) {
  const [projects, setProjects] = useState<ProjectSummaryDTO[] | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [doomed, setDoomed] = useState<ProjectSummaryDTO | null>(null);
  const [creating, setCreating] = useState(false);
  const [query, setQuery] = useState('');
  const [stars, setStars] = usePreference<string[]>('stars', []);
  const [list, setList] = usePreference('list', false);
  const [sort, setSort] = usePreference('sort', 'updated');
  const [collapsed, setCollapsed] = usePreference('collapsed', false);
  const search = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let active = true;
    api.projects().then(
      (data) => { if (active) setProjects(data); },
      (error: Error) => { if (active) setFailure(error.message); },
    );
    const focusSearch = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.code === 'KeyK' && !document.querySelector('dialog[open]')) {
        event.preventDefault();
        search.current?.select();
      }
    };
    window.addEventListener('keydown', focusSearch);
    return () => {
      active = false;
      window.removeEventListener('keydown', focusSearch);
    };
  }, []);

  const create = async (starter?: Starter) => {
    setCreating(true);
    try {
      const project = await api.createProject(starter?.name ?? 'Новый проект');
      if (starter) {
        try {
          await api.saveGraph(project.id, starterGraph(starter.id), null);
        } catch {
          notify('Проект создан, но шаблон не удалось сохранить', { tone: 'error' });
        }
      }
      navigate(`/p/${project.id}`);
    } catch (error) {
      setCreating(false);
      reportError(error);
    }
  };
  const remove = (project: ProjectSummaryDTO) => {
    setDoomed(null);
    api.deleteProject(project.id).then(() => {
      setProjects((all) => all?.filter(({ id }) => id !== project.id) ?? null);
      setStars(stars.filter((id) => id !== project.id));
    }, reportError);
  };

  const title = favorites ? 'Избранное' : 'Все проекты';
  const term = query.trim().toLowerCase();
  const visible = projects?.filter(({ name, id }) =>
    (!favorites || stars.includes(id)) && name.toLowerCase().includes(term),
  );
  if (sort === 'name') visible?.sort((a, b) => a.name.localeCompare(b.name, 'ru', { numeric: true }));
  if (sort === 'oldest') visible?.reverse();

  return (
    <main className="flex h-full flex-col">
      <title>{`${title} — remppeg`}</title>
      <header className="flex shrink-0 items-center justify-between gap-3 border-b border-outline-variant px-4 py-3 sm:px-7 lg:px-10">
        <label className="flex h-14 min-w-0 flex-1 items-center gap-2 rounded-full bg-surface-container-high pr-3 pl-4 text-on-surface-variant focus-within:outline-2 focus-within:outline-primary sm:max-w-lg sm:gap-3">
          <Icon name="material-symbols:search-rounded" size={22} />
          <input ref={search} value={query} onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Escape') setQuery(''); }}
            aria-label="Поиск проектов" placeholder="Поиск проектов" className="min-w-0 grow text-on-surface outline-none placeholder:text-on-surface-variant" />
          {query ? (
            <IconButton size="sm" icon="material-symbols:close-rounded" label="Очистить поиск" onClick={() => setQuery('')} />
          ) : (
            <kbd className="shrink-0 rounded-md border border-outline-variant px-2 py-0.5 font-sans text-small max-sm:hidden">
              {navigator.platform.includes('Mac') ? '⌘ K' : 'Ctrl K'}
            </kbd>
          )}
        </label>
        <Button icon="material-symbols:add-rounded" onClick={() => create()} disabled={creating} className="shrink-0">
          Новый проект
        </Button>
      </header>

      <div className="grow overflow-y-auto">
        <div className="mx-auto max-w-[1740px] px-4 pt-7 pb-10 sm:px-7 lg:px-10">
          {!favorites && !term && (
            <section className="mb-6 sm:mb-9">
              <button type="button" aria-expanded={!collapsed} onClick={() => setCollapsed(!collapsed)}
                className="state-layer -ml-3 flex h-10 items-center gap-2 rounded-full px-3 text-title">
                Быстрый старт
                <Icon name="material-symbols:keyboard-arrow-down-rounded" className={cx('text-on-surface-variant', collapsed && '-rotate-90')} />
              </button>
              {!collapsed && (
                <div className="mt-3 grid gap-3 sm:grid-cols-3 lg:gap-5">
                  {starters.map((item) => (
                    <button type="button" key={item.id} disabled={creating} onClick={() => create(item)}
                      aria-label={`Создать проект «${item.name}»`}
                      className={cx('state-layer group flex h-20 flex-col items-start justify-center overflow-hidden rounded-2xl pl-4 text-left disabled:opacity-38 sm:h-32 xl:h-36 xl:pl-6', item.tone)}>
                      <Artwork id={item.id} />
                      <span className="relative w-[56%] text-title xl:text-title-lg">{item.name}</span>
                      <span className="relative mt-1 w-[56%] text-small xl:text-body">{item.detail}</span>
                    </button>
                  ))}
                </div>
              )}
            </section>
          )}
          <div className="mb-5 flex flex-wrap items-center gap-x-3 gap-y-2">
            <h1 className="mr-auto flex items-center gap-3 text-title-lg">
              {title}
              {visible && <span className="rounded-full bg-surface-container-high px-2 py-0.5 text-small text-on-surface-variant">{visible.length}</span>}
            </h1>
            <label className="state-layer flex h-10 items-center rounded-full text-label text-on-surface-variant">
              <select aria-label="Сортировка" value={sort} onChange={(event) => setSort(event.target.value)}
                className="field-sizing-content h-10 appearance-none rounded-full border border-outline-variant bg-surface pr-9 pl-4 max-sm:size-10 max-sm:opacity-0">
                <option value="updated">Сначала новые</option>
                <option value="oldest">Сначала старые</option>
                <option value="name">По названию</option>
              </select>
              <Icon name="material-symbols:keyboard-arrow-down-rounded" size={18} className="pointer-events-none absolute right-3 max-sm:hidden" />
              <Icon name="material-symbols:sort-rounded" className="pointer-events-none absolute right-2.5 sm:hidden" />
            </label>
            <div className="flex h-10 divide-x divide-outline rounded-full border border-outline">
              {[false, true].map((rows) => (
                <button key={String(rows)} type="button" aria-label={rows ? 'Список' : 'Сетка'} aria-pressed={list === rows}
                  className={cx('state-layer grid w-12 place-items-center first:rounded-l-full last:rounded-r-full', list === rows ? 'bg-secondary-container text-on-secondary-container' : 'text-on-surface')}
                  onClick={() => setList(rows)}>
                  <Icon name={rows ? 'material-symbols:format-list-bulleted-rounded' : 'material-symbols:grid-view-rounded'} size={18} />
                </button>
              ))}
            </div>
          </div>
          {failure ? (
            <EmptyState icon="material-symbols:cloud-off-outline-rounded" title="Не удалось загрузить проекты" text={failure}>
              <Button variant="text" onClick={() => location.reload()}>Повторить</Button>
            </EmptyState>
          ) : !visible ? (
            <p role="status" className="text-on-surface-variant">Загрузка проектов…</p>
          ) : !visible.length ? (
            <div className="flex min-h-72 flex-col items-center justify-center rounded-3xl bg-surface-container-low px-6 py-10 text-center">
              {term ? (
                <EmptyState icon="material-symbols:search-rounded" title="Проекты не найдены" text="Попробуйте другое название.">
                  <Button variant="text" onClick={() => setQuery('')}>Сбросить поиск</Button>
                </EmptyState>
              ) : favorites ? (
                <EmptyState icon="material-symbols:star-outline-rounded" title="В избранном пока пусто" text="Нажмите звезду на карточке проекта, чтобы добавить его сюда.">
                  <Link href="/" className="state-layer inline-flex h-10 items-center rounded-full px-5 text-label text-primary">Все проекты</Link>
                </EmptyState>
              ) : (
                <>
                  <EmptyCanvas />
                  <h2 className="text-title">Здесь будут ваши проекты</h2>
                  <p className="mt-1 text-on-surface-variant">Создайте первый проект{!collapsed && ' или выберите шаблон выше'}.</p>
                  <Button variant="tonal" icon="material-symbols:add-rounded" disabled={creating} onClick={() => create()} className="mt-4">
                    Создать проект
                  </Button>
                </>
              )}
            </div>
          ) : (
            <ul className={list ? 'divide-y divide-outline-variant border-y border-outline-variant' : 'grid grid-cols-[repeat(auto-fill,minmax(min(100%,16rem),1fr))] gap-5'}>
              {visible.map((project) => {
                const starred = stars.includes(project.id);
                return (
                  <li key={project.id} className="group relative">
                    <Link href={`/p/${project.id}`} className={cx('state-layer', list ? 'flex items-center gap-4 py-3 pr-20 pl-2' : 'block overflow-hidden rounded-2xl bg-surface-container-low')}>
                      <div className={cx('flex shrink-0 items-center justify-center overflow-hidden bg-surface-container text-outline', list ? 'h-10 w-16 rounded-lg' : 'aspect-video', !project.thumbUrl && !list && 'bg-[radial-gradient(var(--color-outline-variant)_1px,transparent_1px)] bg-size-[16px_16px]')}>
                        {project.thumbUrl ? (
                          <img src={project.thumbUrl} alt="" loading="lazy" className="size-full object-cover" />
                        ) : (
                          <Icon name="material-symbols:account-tree-outline-rounded" size={list ? 20 : 36} />
                        )}
                      </div>
                      <div className={cx('min-w-0 grow', !list && 'py-3 pr-20 pl-4')}>
                        <h2 className="truncate text-label" title={project.name}>{project.name}</h2>
                        <p className="mt-0.5 truncate text-small text-on-surface-variant">
                          {plural(project.nodeCount, 'нода', 'ноды', 'нод')} · {formatAgo(project.updatedAt)}
                        </p>
                      </div>
                    </Link>
                    <div className={cx('absolute right-2 flex', list ? 'top-1/2 -translate-y-1/2' : 'bottom-4')}>
                      <IconButton size="sm" selected={starred} label={starred ? 'Убрать из избранного' : 'Добавить в избранное'}
                        icon={starred ? 'material-symbols:star-rounded' : 'material-symbols:star-outline-rounded'}
                        className={starred ? 'bg-transparent! text-primary!' : ''}
                        onClick={() => setStars(starred ? stars.filter((id) => id !== project.id) : [...stars, project.id])} />
                      <IconButton size="sm" icon="material-symbols:delete-outline-rounded" label={`Удалить проект «${project.name}»`}
                        onClick={() => setDoomed(project)} className="hover:text-error! pointer-fine:opacity-0 group-hover:opacity-100 focus-visible:opacity-100" />
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
      {doomed && (
        <ConfirmDialog title="Удалить проект?"
          text={`«${doomed.name}» и все загруженные в него файлы исчезнут без возможности восстановления.`}
          action="Удалить" onClose={() => setDoomed(null)} onConfirm={() => remove(doomed)} />
      )}
    </main>
  );
}
