import { isTerminal, type SystemDTO } from '@remppeg/protocol';
import { useEffect, useState } from 'react';
import { api } from '../lib/api.ts';
import { plural } from '../lib/format.ts';
import { navigate } from '../lib/router.ts';
import { redo, undo, useEditor } from '../store/editor.ts';
import { cancel, run } from '../store/session.ts';
import { reportError, useUi } from '../store/ui.ts';
import { Button, cx, Icon, IconButton } from '../ui/controls.tsx';

const SAVING = { saved: 'Сохранено', saving: 'Сохраняю…', failed: 'Не сохранено' };

export function TopBar({ projectId, superProjectId, name, onRename }: {
  projectId: string;
  superProjectId: string | null;
  name: string;
  onRename(name: string): void;
}) {
  const saving = useUi((state) => state.saving);
  const canUndo = useEditor((state) => state.past.length > 0);
  const canRedo = useEditor((state) => state.future.length > 0);
  const empty = useEditor((state) => state.nodes.length === 0);
  // Rounded to a string, so the bar re-renders per percent and not per event.
  const activity = useEditor((state) => {
    const active = Object.values(state.states).filter((s) => s.status !== 'idle' && !isTerminal(s.status));
    if (active.length === 0) return '';
    return `${active.length}`;
  });

  const rename = (value: string) => {
    const next = value.trim();
    if (!next || next === name) return;
    api.renameProject(projectId, next).then((project) => onRename(project.name), reportError);
  };

  return (
    <header className="pointer-events-none absolute inset-x-4 top-4 z-10 flex items-center justify-between gap-3 [&>*]:pointer-events-auto">
      <div className="flex min-w-0 items-center gap-1 rounded-full bg-surface-container-low py-1 pr-4 pl-1">
        <IconButton icon="material-symbols:arrow-back-rounded" label="К проектам" onClick={() => navigate(superProjectId ? `/s/${superProjectId}` : '/')} />
        <input
          key={name}
          defaultValue={name}
          aria-label="Название проекта"
          maxLength={120}
          onBlur={(event) => rename(event.target.value)}
          onKeyDown={(event) => event.key === 'Enter' && event.currentTarget.blur()}
          className="field-sizing-content max-w-64 min-w-16 truncate rounded-lg bg-transparent px-2 py-1 text-title outline-none hover:bg-on-surface/8 focus:bg-surface-container-highest"
        />
        <span className={cx('text-small whitespace-nowrap max-sm:hidden', saving === 'failed' ? 'text-error' : 'text-outline')}>
          {SAVING[saving]}
        </span>
      </div>

      <div className="flex items-center gap-1 rounded-full bg-surface-container-low p-1">
        <Cluster />
        <IconButton icon="material-symbols:undo-rounded" label="Отменить (Ctrl+Z)" disabled={!canUndo} onClick={undo} />
        <IconButton icon="material-symbols:redo-rounded" label="Повторить (Ctrl+Shift+Z)" disabled={!canRedo} onClick={redo} />
        {activity ? (
          <Button variant="danger" icon="material-symbols:stop-rounded" onClick={() => void cancel()}>
            Стоп · {activity}
          </Button>
        ) : (
          <>
            <Button variant="tonal" icon="material-symbols:draft-outline-rounded" disabled={empty}
              title="Черновой рендер: платные нейросети не вызываются (Ctrl+Shift+Enter)" onClick={() => void run([], false, true)}>
              Черновик
            </Button>
            <Button icon="material-symbols:play-arrow-rounded" disabled={empty} title="Ctrl+Enter" onClick={() => void run()}>
              Рендер
            </Button>
          </>
        )}
      </div>
    </header>
  );
}

/** Connection state and the number of FFmpeg replicas currently listening to the queue. */
function Cluster() {
  const connection = useUi((state) => state.connection);
  const [system, setSystem] = useState<SystemDTO | null>(null);
  useEffect(() => {
    const poll = () => api.system().then(setSystem, () => setSystem(null));
    void poll();
    const timer = setInterval(poll, 10_000);
    return () => clearInterval(timer);
  }, []);
  const offline = connection === 'offline';
  const workers = system?.workers ?? null;
  const healthy = !offline && workers !== null && workers > 0;
  return (
    <span className="flex items-center gap-2 px-3 text-small whitespace-nowrap text-on-surface-variant max-md:hidden">
      {healthy ? (
        <span className="size-2 rounded-full bg-port-audio" />
      ) : (
        <Icon name="material-symbols:cloud-off-outline-rounded" size={16} className="text-error" />
      )}
      {offline
        ? 'Нет связи, переподключаюсь'
        : workers === null
          ? 'Подключение…'
          : workers === 0
            ? 'Нет воркеров'
            : plural(workers, 'воркер', 'воркера', 'воркеров')}
      {healthy && system!.gpu > 0 && (
        <span className="rounded-md bg-port-audio/16 px-1.5 text-port-audio" title="Кодирует видеокарта">GPU</span>
      )}
    </span>
  );
}
