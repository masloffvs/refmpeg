import type { ProjectRole, ProjectSummaryDTO, SuperProjectDTO } from '@remppeg/protocol';
import { useEffect, useRef, useState } from 'react';
import { api } from '../lib/api.ts';
import { formatAgo, plural } from '../lib/format.ts';
import { usePoll } from '../lib/poll.ts';
import { navigate } from '../lib/router.ts';
import { notify, reportError } from '../store/ui.ts';
import { Button, cx, EmptyState, Icon, IconButton } from '../ui/controls.tsx';
import { ConfirmDialog } from '../ui/overlays.tsx';
import { Artwork, EmptyCanvas } from './Artwork.tsx';
import { starterGraph, starters, type Starter } from './starters.ts';
import { MoveMenu, NameDialog, PROJECT_DRAG, RenderPanel, RoleMenu, ROLES, SuperProjectTiles } from './SuperProjects.tsx';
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

export function HomePage({ favorites, superId }: { favorites: boolean; superId?: string | undefined }) {
  const [projects, setProjects] = useState<ProjectSummaryDTO[] | null>(null);
  const [folders, setFolders] = useState<SuperProjectDTO[]>([]);
  const [moving, setMoving] = useState<{ project: ProjectSummaryDTO; at: { x: number; y: number } } | null>(null);
  /** The dialog of a name: of a new super project, maybe for a project, or of the open one. */
  const [naming, setNaming] = useState<{ rename: boolean; project?: ProjectSummaryDTO } | null>(null);
  const [dissolving, setDissolving] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [doomed, setDoomed] = useState<ProjectSummaryDTO | null>(null);
  const [creating, setCreating] = useState(false);
  const [query, setQuery] = useState('');
  const [stars, setStars] = usePreference<string[]>('stars', []);
  const [list, setList] = usePreference('list', false);
  const [sort, setSort] = usePreference('sort', 'updated');
  const [collapsed, setCollapsed] = usePreference('collapsed', false);
  const search = useRef<HTMLInputElement>(null);
  const [marking, setMarking] = useState<{ project: ProjectSummaryDTO; at: { x: number; y: number } } | null>(null);
  const [polled] = usePoll(api.renders, 3000);
  const renders = polled ?? [];
  const [reviews] = usePoll(api.reviews, 10_000);
  const waiting = reviews?.filter((review) => review.superProjectId === superId && review.status === 'pending').length ?? 0;

  // A render that ended may have brought a new picture for its card.
  const rendering = renders.map((render) => render.projectId).sort().join();
  const before = useRef(rendering);
  useEffect(() => {
    const ended = before.current.split(',').some((id) => id && !rendering.includes(id));
    before.current = rendering;
    if (ended) api.projects().then(setProjects, () => {});
  }, [rendering]);

  useEffect(() => {
    let active = true;
    Promise.all([api.projects(), api.superProjects()]).then(
      ([data, supers]) => {
        if (!active) return;
        setFolders(supers);
        setProjects(data);
      },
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
      const project = await api.createProject(starter?.name ?? 'Новый проект', superId ?? null);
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

  const move = (projectId: string, superProjectId: string | null) => {
    setMoving(null);
    api.moveProject(projectId, superProjectId).then(() => {
      setProjects((all) => all?.map((project) => (project.id === projectId ? { ...project, superProjectId } : project)) ?? null);
    }, reportError);
  };
  const mark = (projectId: string, role: ProjectRole | null) => {
    setMarking(null);
    api.setRole(projectId, role).then(() => {
      setProjects((all) => all?.map((project) => (project.id === projectId ? { ...project, role } : project)) ?? null);
    }, reportError);
  };
  const submitName = (name: string) => {
    const wanted = naming!;
    setNaming(null);
    if (wanted.rename) {
      api.renameSuperProject(superId!, name).then(
        (renamed) => setFolders((all) => all.map((folder) => (folder.id === renamed.id ? renamed : folder))),
        reportError,
      );
      return;
    }
    api.createSuperProject(name).then((made) => {
      setFolders((all) => [...all, made]);
      if (wanted.project) move(wanted.project.id, made.id);
    }, reportError);
  };
  const dissolve = () => {
    setDissolving(false);
    api.deleteSuperProject(superId!).then(() => navigate('/'), reportError);
  };

  const folder = folders.find(({ id }) => id === superId);
  const missing = !!superId && !!projects && !folder;
  const term = query.trim().toLowerCase();
  // Projects of super projects are inside their tiles, but a search and the stars reach them all.
  const loose = !superId && !favorites && !term && folders.length > 0;
  const title = favorites ? 'Избранное' : superId ? folder?.name ?? 'Суперпроект' : loose ? 'Без суперпроекта' : 'Все проекты';
  const visible = projects?.filter(({ name, id, superProjectId }) =>
    (!favorites || stars.includes(id)) && (!superId || superProjectId === superId) && (!loose || !superProjectId)
    && name.toLowerCase().includes(term),
  );
  if (sort === 'name') visible?.sort((a, b) => a.name.localeCompare(b.name, 'ru', { numeric: true }));
  if (sort === 'oldest') visible?.reverse();

  // In a super project the chain reads from the top: where it begins, the rest, what comes out.
  const marked = !!superId && !!visible?.some((project) => project.role);
  const groups = !visible ? []
    : marked
      ? [
          { title: ROLES.entry.section, projects: visible.filter((project) => project.role === 'entry') },
          { title: 'Между ними', projects: visible.filter((project) => !project.role) },
          { title: ROLES.final.section, projects: visible.filter((project) => project.role === 'final') },
        ].filter((group) => group.projects.length > 0)
      : [{ title: null, projects: visible }];

  const flag = (project: ProjectSummaryDTO, className?: string) => (
    <IconButton size="sm" label={`Роль проекта «${project.name}»`}
      icon={project.role ? ROLES[project.role].icon : 'material-symbols:flag-outline-rounded'}
      onClick={(event) => {
        const { left, bottom } = event.currentTarget.getBoundingClientRect();
        setMarking({ project, at: { x: left, y: bottom + 4 } });
      }}
      className={cx(className, project.role ? 'text-primary!' : 'pointer-fine:opacity-0 group-hover:opacity-100 focus-visible:opacity-100')} />
  );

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
          {superId && (
            <Link href="/" className="state-layer mb-4 -ml-3 inline-flex h-10 items-center gap-2 rounded-full px-3 text-label text-on-surface-variant">
              <Icon name="material-symbols:arrow-back-rounded" />
              Все проекты
            </Link>
          )}
          {!favorites && !superId && !term && (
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
          {!favorites && !superId && !term && folders.length > 0 && projects && (
            <SuperProjectTiles folders={folders} projects={projects} renders={renders} onMove={move} />
          )}
          {folder && projects && <RenderPanel projects={projects.filter((project) => project.superProjectId === folder.id)} renders={renders} />}
          <div className="mb-5 flex flex-wrap items-center gap-x-3 gap-y-2">
            <h1 className="mr-auto flex items-center gap-3 text-title-lg">
              {title}
              {visible && <span className="rounded-full bg-surface-container-high px-2 py-0.5 text-small text-on-surface-variant">{visible.length}</span>}
            </h1>
            {folder && waiting > 0 && (
              <Button variant="tonal" icon="material-symbols:rate-review-outline-rounded" onClick={() => navigate(`/review/${folder.id}`)}>
                На оценку: {waiting}
              </Button>
            )}
            {folder && (
              <div className="flex">
                <IconButton icon="material-symbols:edit-outline-rounded" label="Переименовать суперпроект" onClick={() => setNaming({ rename: true })} />
                <IconButton icon="material-symbols:delete-outline-rounded" label="Удалить суперпроект" onClick={() => setDissolving(true)} />
              </div>
            )}
            {!favorites && !superId && (
              <Button variant="tonal" icon="material-symbols:create-new-folder-outline-rounded" onClick={() => setNaming({ rename: false })}>
                Суперпроект
              </Button>
            )}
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
          ) : missing ? (
            <EmptyState icon="material-symbols:folder-off-outline-rounded" title="Суперпроект не найден" text="Возможно, его удалили." />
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
              ) : superId ? (
                <EmptyState icon="material-symbols:folder-outline-rounded" title="В суперпроекте пусто" text="Создайте проект здесь или переместите готовый с главной.">
                  <Button variant="tonal" icon="material-symbols:add-rounded" disabled={creating} onClick={() => create()}>Создать проект</Button>
                </EmptyState>
              ) : loose && projects!.length > 0 ? (
                <p className="text-on-surface-variant">Все проекты разложены по суперпроектам.</p>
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
            groups.map((group) => (
            <section key={group.title ?? 'all'} aria-label={group.title ?? undefined} className="not-first:mt-8">
            {group.title && <h2 className="mb-3 text-title">{group.title}</h2>}
            <ul className={list ? 'divide-y divide-outline-variant border-y border-outline-variant' : 'grid grid-cols-[repeat(auto-fill,minmax(min(100%,16rem),1fr))] gap-5'}>
              {group.projects.map((project) => {
                const render = renders.find((one) => one.projectId === project.id);
                const starred = stars.includes(project.id);
                const home = superId ? undefined : folders.find(({ id }) => id === project.superProjectId);
                return (
                  <li key={project.id} className="group relative" draggable
                    onDragStart={(event) => event.dataTransfer.setData(PROJECT_DRAG, project.id)}>
                    <Link href={`/p/${project.id}`} draggable={false} className={cx('state-layer', list ? cx('flex items-center gap-4 py-3 pl-2', superId ? 'pr-36' : 'pr-28') : 'block overflow-hidden rounded-2xl bg-surface-container-low')}>
                      <div className={cx('flex shrink-0 items-center justify-center overflow-hidden bg-surface-container text-outline', list ? 'h-10 w-16 rounded-lg' : 'aspect-video', !project.thumbUrl && !list && 'bg-[radial-gradient(var(--color-outline-variant)_1px,transparent_1px)] bg-size-[16px_16px]')}>
                        {project.thumbUrl ? (
                          <img src={project.thumbUrl} alt="" loading="lazy" draggable={false} className="size-full object-cover" />
                        ) : (
                          <Icon name="material-symbols:account-tree-outline-rounded" size={list ? 20 : 36} />
                        )}
                      </div>
                      <div className={cx('min-w-0 grow', !list && 'py-3 pr-28 pl-4')}>
                        <h2 className="truncate text-label" title={project.name}>{project.name}</h2>
                        <p className="mt-0.5 truncate text-small text-on-surface-variant">
                          {render && <span className="text-primary">Рендерится {render.done}/{render.total} · </span>}
                          {project.role && !marked && `${ROLES[project.role].name} · `}
                          {home && `${home.name} · `}{plural(project.nodeCount, 'нода', 'ноды', 'нод')} · {formatAgo(project.updatedAt)}
                        </p>
                      </div>
                    </Link>
                    {/* In a grid the flag sits on the picture, so that the name keeps its room. */}
                    {superId && !list && <div className="absolute top-2 right-2">{flag(project, 'bg-surface-container-high/90')}</div>}
                    <div className={cx('absolute right-2 flex', list ? 'top-1/2 -translate-y-1/2' : 'bottom-4')}>
                      <IconButton size="sm" selected={starred} label={starred ? 'Убрать из избранного' : 'Добавить в избранное'}
                        icon={starred ? 'material-symbols:star-rounded' : 'material-symbols:star-outline-rounded'}
                        className={starred ? 'bg-transparent! text-primary!' : ''}
                        onClick={() => setStars(starred ? stars.filter((id) => id !== project.id) : [...stars, project.id])} />
                      {superId && list && flag(project)}
                      <IconButton size="sm" icon="material-symbols:drive-file-move-outline-rounded" label={`Переместить проект «${project.name}»`}
                        onClick={(event) => {
                          // Under the button, so that it works from the keyboard too.
                          const { left, bottom } = event.currentTarget.getBoundingClientRect();
                          setMoving({ project, at: { x: left, y: bottom + 4 } });
                        }}
                        className="pointer-fine:opacity-0 group-hover:opacity-100 focus-visible:opacity-100" />
                      <IconButton size="sm" icon="material-symbols:delete-outline-rounded" label={`Удалить проект «${project.name}»`}
                        onClick={() => setDoomed(project)} className="hover:text-error! pointer-fine:opacity-0 group-hover:opacity-100 focus-visible:opacity-100" />
                    </div>
                  </li>
                );
              })}
            </ul>
            </section>
            ))
          )}
        </div>
      </div>
      {doomed && (
        <ConfirmDialog title="Удалить проект?"
          text={`«${doomed.name}» со всеми загруженными в него файлами и материалами на оценку исчезнет без возможности восстановления.`}
          action="Удалить" onClose={() => setDoomed(null)} onConfirm={() => remove(doomed)} />
      )}
      {marking && (
        <RoleMenu at={marking.at} current={marking.project.role} onClose={() => setMarking(null)}
          onPick={(role) => mark(marking.project.id, role)} />
      )}
      {moving && (
        <MoveMenu at={moving.at} folders={folders} current={moving.project.superProjectId} onClose={() => setMoving(null)}
          onMove={(id) => move(moving.project.id, id)}
          onCreate={() => {
            setNaming({ rename: false, project: moving.project });
            setMoving(null);
          }} />
      )}
      {naming && (
        <NameDialog title={naming.rename ? 'Переименовать суперпроект' : 'Новый суперпроект'}
          action={naming.rename ? 'Сохранить' : 'Создать'} initial={naming.rename ? folder?.name ?? '' : ''}
          onSubmit={submitName} onClose={() => setNaming(null)} />
      )}
      {dissolving && folder && (
        <ConfirmDialog title="Удалить суперпроект?" text={`«${folder.name}» исчезнет, а проекты из него останутся на главной.`}
          action="Удалить" onClose={() => setDissolving(false)} onConfirm={dissolve} />
      )}
    </main>
  );
}
