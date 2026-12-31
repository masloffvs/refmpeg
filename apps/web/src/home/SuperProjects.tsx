/** Super projects on the home page: their tiles, what renders in them, and the menus of their projects. */
import type { ProjectRole, ProjectSummaryDTO, RenderDTO, SuperProjectDTO } from '@remppeg/protocol';
import { useState, type DragEvent } from 'react';
import { plural } from '../lib/format.ts';
import { Button, cx, Icon, LinearProgress } from '../ui/controls.tsx';
import { Dialog, MenuItem, Popup } from '../ui/overlays.tsx';
import { Link } from './Workspace.tsx';

/** What a dragged project card carries: its id. */
export const PROJECT_DRAG = 'application/x-remppeg-project';

export const ROLES: Record<ProjectRole, { name: string; icon: string; section: string }> = {
  entry: { name: 'Точка входа', icon: 'material-symbols:login-rounded', section: 'Точки входа' },
  final: { name: 'Финальная точка', icon: 'material-symbols:flag-outline-rounded', section: 'Финальные точки' },
};

function Tile({ folder, projects, rendering, onDrop }: {
  folder: SuperProjectDTO;
  projects: ProjectSummaryDTO[];
  /** How many of its projects are rendering now. */
  rendering: number;
  onDrop(projectId: string): void;
}) {
  const [over, setOver] = useState(false);
  const thumbs = projects.flatMap((project) => project.thumbUrl ?? []).slice(0, 4);
  const accept = (event: DragEvent) => {
    if (!event.dataTransfer.types.includes(PROJECT_DRAG)) return;
    event.preventDefault();
    setOver(true);
  };
  return (
    <li
      onDragEnter={accept}
      onDragOver={accept}
      onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false); }}
      onDrop={(event) => {
        event.preventDefault();
        setOver(false);
        const id = event.dataTransfer.getData(PROJECT_DRAG);
        if (id) onDrop(id);
      }}
    >
      <Link href={`/s/${folder.id}`} draggable={false}
        className={cx('state-layer flex items-center gap-3 rounded-2xl bg-surface-container-low p-3', over && 'outline-2 outline-primary')}>
        <span className="grid size-16 shrink-0 grid-cols-2 grid-rows-2 gap-0.5 overflow-hidden rounded-xl bg-surface-container text-outline">
          {thumbs.length > 0 ? (
            thumbs.map((url) => (
              <img key={url} src={url} alt="" loading="lazy" draggable={false}
                className={cx('size-full object-cover', thumbs.length === 1 && 'col-span-2 row-span-2', thumbs.length === 2 && 'row-span-2')} />
            ))
          ) : (
            <Icon name="material-symbols:folder-outline-rounded" size={28} className="col-span-2 row-span-2 place-self-center" />
          )}
        </span>
        <span className="min-w-0">
          <span className="block truncate text-label" title={folder.name}>{folder.name}</span>
          <span className="mt-0.5 block text-small text-on-surface-variant">
            {plural(projects.length, 'проект', 'проекта', 'проектов')}
            {rendering > 0 && <span className="text-primary"> · рендерится {rendering}</span>}
          </span>
        </span>
      </Link>
    </li>
  );
}

export function SuperProjectTiles({ folders, projects, renders, onMove }: {
  folders: SuperProjectDTO[];
  projects: ProjectSummaryDTO[];
  renders: RenderDTO[];
  onMove(projectId: string, superProjectId: string): void;
}) {
  return (
    <section aria-label="Суперпроекты" className="mb-6 sm:mb-9">
      <h2 className="mb-3 text-title">Суперпроекты</h2>
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,16rem),1fr))] gap-3 lg:gap-5">
        {folders.map((folder) => {
          const inside = projects.filter((project) => project.superProjectId === folder.id);
          return (
            <Tile key={folder.id} folder={folder} projects={inside}
              rendering={inside.filter((project) => renders.some((render) => render.projectId === project.id)).length}
              onDrop={(projectId) => onMove(projectId, folder.id)} />
          );
        })}
      </ul>
    </section>
  );
}

export function NameDialog({ title, action, initial = '', onSubmit, onClose }: {
  title: string;
  action: string;
  initial?: string;
  onSubmit(name: string): void;
  onClose(): void;
}) {
  const [name, setName] = useState(initial);
  return (
    <Dialog title={title} onClose={onClose}>
      <form onSubmit={(event) => {
        event.preventDefault();
        if (name.trim()) onSubmit(name.trim());
      }}>
        <input autoFocus value={name} maxLength={120} aria-label="Название суперпроекта" placeholder="Название"
          onChange={(event) => setName(event.target.value)}
          className="mt-4 h-12 w-full rounded-xl border border-outline bg-transparent px-4 outline-none focus:border-primary" />
        <div className="mt-6 flex justify-end gap-2">
          <Button variant="text" onClick={onClose}>Отмена</Button>
          <Button type="submit" disabled={!name.trim()}>{action}</Button>
        </div>
      </form>
    </Dialog>
  );
}

export function MoveMenu({ at, folders, current, onMove, onCreate, onClose }: {
  at: { x: number; y: number };
  folders: SuperProjectDTO[];
  current: string | null;
  onMove(superProjectId: string | null): void;
  onCreate(): void;
  onClose(): void;
}) {
  return (
    <Popup at={at} onClose={onClose} className="w-64">
      <div role="menu" aria-label="Переместить в суперпроект" className="max-h-80 overflow-y-auto py-2">
        {folders.map((folder) => (
          <MenuItem key={folder.id} label={folder.name} disabled={folder.id === current}
            icon={folder.id === current ? 'material-symbols:check-rounded' : 'material-symbols:folder-outline-rounded'}
            onClick={() => onMove(folder.id)} />
        ))}
        <MenuItem icon="material-symbols:create-new-folder-outline-rounded" label="Новый суперпроект" onClick={onCreate} />
        {current && <MenuItem icon="material-symbols:folder-off-outline-rounded" label="Убрать из суперпроекта" onClick={() => onMove(null)} />}
      </div>
    </Popup>
  );
}

/** What the projects of a super project are rendering at this moment. */
export function RenderPanel({ projects, renders }: { projects: ProjectSummaryDTO[]; renders: RenderDTO[] }) {
  const busy = projects.flatMap((project) => {
    const render = renders.find((one) => one.projectId === project.id);
    return render ? [{ project, render }] : [];
  });
  return (
    <section aria-label="Сейчас рендерится" className="mb-6 rounded-2xl bg-surface-container-low p-4">
      <h2 className="flex items-center gap-2 text-title">
        <Icon name="material-symbols:progress-activity" className={cx(busy.length > 0 ? 'animate-spin text-primary' : 'text-outline')} />
        {busy.length > 0 ? `Сейчас рендерится: ${busy.length}` : 'Сейчас ничего не рендерится'}
      </h2>
      {busy.length > 0 && (
        <ul className="mt-3 flex flex-col gap-3">
          {busy.map(({ project, render }) => (
            <li key={project.id}>
              <div className="mb-1 flex flex-wrap items-baseline gap-x-3">
                <Link href={`/p/${project.id}`} className="text-label text-primary hover:underline">{project.name}</Link>
                <span className="text-small text-on-surface-variant">
                  {render.draft && 'черновик · '}готово {render.done} из {render.total} нод
                  {render.running.length > 0 && ` · идёт: ${render.running.join(', ')}`}
                </span>
              </div>
              <LinearProgress value={render.progress} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function RoleMenu({ at, current, onPick, onClose }: {
  at: { x: number; y: number };
  current: ProjectRole | null;
  onPick(role: ProjectRole | null): void;
  onClose(): void;
}) {
  return (
    <Popup at={at} onClose={onClose} className="w-64">
      <div role="menu" aria-label="Роль проекта" className="py-2">
        {(Object.keys(ROLES) as ProjectRole[]).map((role) => (
          <MenuItem key={role} label={ROLES[role].name} disabled={role === current}
            icon={role === current ? 'material-symbols:check-rounded' : ROLES[role].icon} onClick={() => onPick(role)} />
        ))}
        {current && <MenuItem icon="material-symbols:close-rounded" label="Обычный проект" onClick={() => onPick(null)} />}
      </div>
    </Popup>
  );
}
