import type { ProjectSummaryDTO } from '@remppeg/protocol';
import { useEffect, useState } from 'react';
import { api } from '../lib/api.ts';
import { formatAgo, plural } from '../lib/format.ts';
import { navigate } from '../lib/router.ts';
import { reportError } from '../store/ui.ts';
import { Button, EmptyState, Icon, IconButton } from '../ui/controls.tsx';
import { ConfirmDialog } from '../ui/overlays.tsx';

export function HomePage() {
  const [projects, setProjects] = useState<ProjectSummaryDTO[] | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [doomed, setDoomed] = useState<ProjectSummaryDTO | null>(null);
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    api.projects().then(setProjects, (error: Error) => setFailure(error.message));
  }, []);

  const create = () => {
    setCreating(true);
    api.createProject('Новый проект').then(
      (project) => navigate(`/p/${project.id}`),
      (error) => {
        setCreating(false);
        reportError(error);
      },
    );
  };
  const remove = (project: ProjectSummaryDTO) => {
    setDoomed(null);
    api.deleteProject(project.id).then(
      () => setProjects((list) => list?.filter(({ id }) => id !== project.id) ?? null),
      reportError,
    );
  };
  const button = (
    <Button icon="material-symbols:add-rounded" disabled={creating} onClick={create}>Новый проект</Button>
  );

  return (
    <main className="mx-auto h-full max-w-6xl overflow-y-auto px-6 py-10">
      <title>Проекты — remppeg</title>
      <header className="flex items-center justify-between gap-4 pb-8">
        <h1 className="grow text-headline">Проекты</h1>
        <Button variant="tonal" icon="material-symbols:key-outline-rounded" onClick={() => navigate('/keys')}>
          Ключи
        </Button>
        {projects && projects.length > 0 && button}
      </header>
      {failure && (
        <EmptyState icon="material-symbols:cloud-off-outline-rounded" title="Не удалось загрузить проекты" text={failure} />
      )}
      {projects?.length === 0 && (
        <EmptyState
          icon="material-symbols:movie-edit-outline-rounded"
          title="Пока пусто"
          text="В проекте живут холст с нодами, медиатека и результаты рендеров."
        >
          {button}
        </EmptyState>
      )}
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(16rem,1fr))] gap-4">
        {projects?.map((project) => (
          <li key={project.id} className="group relative">
            <a
              href={`/p/${project.id}`}
              onClick={(event) => {
                if (event.ctrlKey || event.metaKey || event.button !== 0) return;
                event.preventDefault();
                navigate(`/p/${project.id}`);
              }}
              className="state-layer block rounded-3xl bg-surface-container-low p-2 pb-4"
            >
              <div className="flex aspect-video items-center justify-center overflow-hidden rounded-2xl bg-surface-container text-outline-variant">
                {project.thumbUrl ? (
                  <img src={project.thumbUrl} alt="" className="size-full object-cover" />
                ) : (
                  <Icon name="material-symbols:account-tree-outline-rounded" size={40} />
                )}
              </div>
              <h2 className="truncate px-2 pt-3 text-title">{project.name}</h2>
              <p className="px-2 text-small text-on-surface-variant">
                {plural(project.nodeCount, 'нода', 'ноды', 'нод')} · {formatAgo(project.updatedAt)}
              </p>
            </a>
            <IconButton
              size="sm"
              icon="material-symbols:delete-outline-rounded"
              label={`Удалить проект «${project.name}»`}
              onClick={() => setDoomed(project)}
              className="!absolute right-3 bottom-5 opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
            />
          </li>
        ))}
      </ul>
      {doomed && (
        <ConfirmDialog
          title="Удалить проект?"
          text={`«${doomed.name}» и все загруженные в него файлы исчезнут без возможности восстановления.`}
          action="Удалить"
          onClose={() => setDoomed(null)}
          onConfirm={() => remove(doomed)}
        />
      )}
    </main>
  );
}
