import type { ProjectSummaryDTO } from '@remppeg/protocol';
import { useEffect, useRef, useState } from 'react';
import { api } from '../lib/api.ts';
import { formatAgo, plural } from '../lib/format.ts';
import { navigate } from '../lib/router.ts';
import { notify, reportError } from '../store/ui.ts';
import { cx, EmptyState, Icon, IconButton } from '../ui/controls.tsx';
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
      <header className="flex shrink-0 items-center justify-between gap-3 border-b border-[#343437] px-4 py-4 sm:px-7 lg:px-10">
        <label className="flex h-9 min-w-0 flex-1 items-center gap-2 rounded-lg border border-[#39393e] bg-[#232326] px-3 text-[#abaeb8] focus-within:border-[#70baff] sm:max-w-96">
          <Icon name="material-symbols:search-rounded" />
          <input ref={search} value={query} onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Escape') setQuery(''); }}
            aria-label="Поиск проектов" placeholder="Поиск проектов" className="min-w-0 grow text-on-surface outline-none placeholder:text-[#a2a3ae]" />
          {query ? (
            <button type="button" aria-label="Очистить поиск" onClick={() => setQuery('')}><Icon name="material-symbols:close-rounded" size={17} /></button>
          ) : (
            <kbd className="shrink-0 rounded border border-[#48484d] px-1.5 font-sans text-small leading-5 max-sm:hidden">
              {navigator.platform.includes('Mac') ? '⌘ K' : 'Ctrl K'}
            </kbd>
          )}
        </label>
        <button type="button" onClick={() => create()} disabled={creating}
          className="flex h-9 shrink-0 items-center gap-1.5 rounded-lg bg-[#1678df] px-3 text-label text-[#fff] transition-colors hover:bg-[#2286f1] disabled:opacity-50 sm:pr-4">
          <Icon name="material-symbols:add-rounded" /> Новый проект
        </button>
      </header>

      <div className="grow overflow-y-auto">
        <div className="mx-auto max-w-[1740px] px-4 pt-7 pb-10 sm:px-7 lg:px-10">
          {!favorites && !term && (
            <section className="mb-6 sm:mb-9">
              <button type="button" aria-expanded={!collapsed} onClick={() => setCollapsed(!collapsed)}
                className="flex items-center gap-1.5 text-title font-semibold">
                Быстрый старт
                <Icon name="material-symbols:keyboard-arrow-down-rounded" className={cx('text-[#acaeb8]', collapsed && '-rotate-90')} />
              </button>
              {!collapsed && (
                <div className="mt-4 grid gap-3 sm:grid-cols-3 lg:gap-5">
                  {starters.map((item) => (
                    <button type="button" key={item.id} disabled={creating} onClick={() => create(item)}
                      style={{ backgroundColor: item.color }} aria-label={`Создать проект «${item.name}»`}
                      className="group relative flex h-20 flex-col items-start justify-center overflow-hidden rounded-xl pl-4 text-left text-[#191821] disabled:opacity-60 sm:h-32 xl:h-36 xl:pl-6">
                      <Artwork id={item.id} />
                      <span className="relative w-[56%] text-[16px] leading-tight font-semibold tracking-tight xl:text-[19px]">{item.name}</span>
                      <span className="relative mt-1.5 w-[56%] text-[13px] leading-tight text-[#191821]/80">{item.detail}</span>
                    </button>
                  ))}
                </div>
              )}
            </section>
          )}
          <div className="mb-5 flex flex-wrap items-center gap-x-3 gap-y-2">
            <h1 className="mr-auto flex items-center gap-2.5 text-[21px] leading-8 font-semibold tracking-tight">
              {title}
              {visible && <span className="rounded-md bg-[#2b2b30] px-2 text-small leading-5 font-medium text-[#c5c6cf]">{visible.length}</span>}
            </h1>
            <label className="relative flex h-8 items-center text-[13px] text-[#c5c6cf] hover:text-[#fff]">
              <select aria-label="Сортировка" value={sort} onChange={(event) => setSort(event.target.value)}
                className="field-sizing-content appearance-none rounded-md bg-[#19191b] py-1 pr-6 pl-2 max-sm:size-8 max-sm:opacity-0">
                <option value="updated">Сначала новые</option>
                <option value="oldest">Сначала старые</option>
                <option value="name">По названию</option>
              </select>
              <Icon name="material-symbols:keyboard-arrow-down-rounded" size={18} className="pointer-events-none absolute right-0 max-sm:hidden" />
              <Icon name="material-symbols:sort-rounded" className="pointer-events-none absolute right-1.5 sm:hidden" />
            </label>
            <div className="flex rounded-lg border border-[#3b3b40] p-0.5">
              {[false, true].map((rows) => (
                <button key={String(rows)} type="button" aria-label={rows ? 'Список' : 'Сетка'} aria-pressed={list === rows}
                  className={cx('grid h-7 w-8 place-items-center rounded-md', list === rows ? 'bg-[#404047]' : 'text-[#a2a3ae] hover:text-on-surface')}
                  onClick={() => setList(rows)}>
                  <Icon name={rows ? 'material-symbols:format-list-bulleted-rounded' : 'material-symbols:grid-view-rounded'} size={18} />
                </button>
              ))}
            </div>
          </div>
          {failure ? (
            <EmptyState icon="material-symbols:cloud-off-outline-rounded" title="Не удалось загрузить проекты" text={failure}>
              <button type="button" className="text-primary" onClick={() => location.reload()}>Повторить</button>
            </EmptyState>
          ) : !visible ? (
            <p role="status" className="text-on-surface-variant">Загрузка проектов…</p>
          ) : !visible.length ? (
            <div className="flex min-h-72 flex-col items-center justify-center rounded-xl border border-dashed border-[#3b3b42] px-6 py-10 text-center">
              {term ? (
                <EmptyState icon="material-symbols:search-rounded" title="Проекты не найдены" text="Попробуйте другое название.">
                  <button type="button" onClick={() => setQuery('')} className="text-primary">Сбросить поиск</button>
                </EmptyState>
              ) : favorites ? (
                <EmptyState icon="material-symbols:star-outline-rounded" title="В избранном пока пусто" text="Нажмите звезду на карточке проекта, чтобы добавить его сюда.">
                  <Link href="/" className="text-primary">Все проекты</Link>
                </EmptyState>
              ) : (
                <>
                  <EmptyCanvas />
                  <h2 className="text-title font-semibold">Здесь будут ваши проекты</h2>
                  <p className="mt-1 text-[#a6a7b2]">Создайте первый проект{!collapsed && ' или выберите шаблон выше'}.</p>
                  <button type="button" disabled={creating} onClick={() => create()} className="mt-4 flex items-center gap-1 text-label text-[#83bfff] hover:underline">
                    <Icon name="material-symbols:add-rounded" size={18} /> Создать проект
                  </button>
                </>
              )}
            </div>
          ) : (
            <ul className={list ? 'divide-y divide-[#343437] border-y border-[#343437]' : 'grid grid-cols-[repeat(auto-fill,minmax(min(100%,16rem),1fr))] gap-5'}>
              {visible.map((project) => {
                const starred = stars.includes(project.id);
                return (
                  <li key={project.id} className={cx('group relative', list && 'hover:bg-[#232326]')}>
                    <Link href={`/p/${project.id}`} className={cx(list ? 'flex items-center gap-4 py-3 pr-20 pl-2' : 'block overflow-hidden rounded-xl border border-[#39393e] bg-[#232326] hover:border-[#70baff]')}>
                      <div className={cx('flex shrink-0 items-center justify-center overflow-hidden bg-[#2d2d33] text-[#848593]', list ? 'h-10 w-16 rounded' : 'aspect-video', !project.thumbUrl && !list && 'bg-[radial-gradient(#414147_1px,transparent_1px)] bg-size-[16px_16px]')}>
                        {project.thumbUrl ? (
                          <img src={project.thumbUrl} alt="" loading="lazy" className="size-full object-cover" />
                        ) : (
                          <Icon name="material-symbols:account-tree-outline-rounded" size={list ? 20 : 36} />
                        )}
                      </div>
                      <div className={cx('min-w-0 grow', !list && 'py-3 pr-20 pl-4')}>
                        <h2 className="truncate text-label" title={project.name}>{project.name}</h2>
                        <p className="mt-0.5 truncate text-small text-[#afb1bb]">
                          {plural(project.nodeCount, 'нода', 'ноды', 'нод')} · {formatAgo(project.updatedAt)}
                        </p>
                      </div>
                    </Link>
                    <div className={cx('absolute right-2 flex', list ? 'top-1/2 -translate-y-1/2' : 'bottom-4')}>
                      <IconButton size="sm" selected={starred} label={starred ? 'Убрать из избранного' : 'Добавить в избранное'}
                        icon={starred ? 'material-symbols:star-rounded' : 'material-symbols:star-outline-rounded'}
                        className={starred ? 'bg-transparent! text-[#ffce65]!' : ''}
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
