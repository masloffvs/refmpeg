/** Super projects on the home page: their tiles, the dialog that names one, the menu that moves. */
import type { ProjectSummaryDTO, SuperProjectDTO } from '@remppeg/protocol';
import { useState, type DragEvent } from 'react';
import { plural } from '../lib/format.ts';
import { Button, cx, Icon } from '../ui/controls.tsx';
import { Dialog, MenuItem, Popup } from '../ui/overlays.tsx';
import { Link } from './Workspace.tsx';

/** What a dragged project card carries: its id. */
export const PROJECT_DRAG = 'application/x-remppeg-project';

function Tile({ folder, projects, onDrop }: {
  folder: SuperProjectDTO;
  projects: ProjectSummaryDTO[];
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
          <span className="mt-0.5 block text-small text-on-surface-variant">{plural(projects.length, 'проект', 'проекта', 'проектов')}</span>
        </span>
      </Link>
    </li>
  );
}

export function SuperProjectTiles({ folders, projects, onMove }: {
  folders: SuperProjectDTO[];
  projects: ProjectSummaryDTO[];
  onMove(projectId: string, superProjectId: string): void;
}) {
  return (
    <section aria-label="Суперпроекты" className="mb-6 sm:mb-9">
      <h2 className="mb-3 text-title">Суперпроекты</h2>
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,16rem),1fr))] gap-3 lg:gap-5">
        {folders.map((folder) => (
          <Tile key={folder.id} folder={folder}
            projects={projects.filter((project) => project.superProjectId === folder.id)}
            onDrop={(projectId) => onMove(projectId, folder.id)} />
        ))}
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
