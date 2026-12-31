import type { ProjectDTO } from '@remppeg/protocol';
import { ReactFlowProvider, useReactFlow } from '@xyflow/react';
import { useEffect, useRef, useState } from 'react';
import { navigate } from '../lib/router.ts';
import {
  addNode, duplicateNodes, groupNodes, redo, selectAll, selectedNodes, undo, ungroupSelected, useEditor,
} from '../store/editor.ts';
import { openSession, run, uploadToCanvas } from '../store/session.ts';
import { openMenu, openPicker, openRemotion, togglePanel, useUi, type Panel } from '../store/ui.ts';
import { Button, cx, EmptyState, Icon, IconButton } from '../ui/controls.tsx';
import { Canvas } from './Canvas.tsx';
import { HistoryPanel } from './HistoryPanel.tsx';
import { Inspector } from './Inspector.tsx';
import { MediaPanel } from './MediaPanel.tsx';
import { Menus } from './Menus.tsx';
import { ModelPicker } from './ModelPicker.tsx';
import { NodeCatalog } from './NodeCatalog.tsx';
import { RemotionDialog } from './RemotionDialog.tsx';
import { TopBar } from './TopBar.tsx';

export function EditorPage({ projectId }: { projectId: string }) {
  const [project, setProject] = useState<ProjectDTO | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  useEffect(() => {
    let close: (() => void) | null = null;
    let left = false;
    openSession(projectId).then(
      (session) => {
        if (left) return session.close();
        close = session.close;
        setProject(session.project);
      },
      (error: Error) => setFailure(error.message),
    );
    return () => {
      left = true;
      close?.();
    };
  }, [projectId]);

  if (failure) {
    return (
      <main className="flex h-full items-center justify-center">
        <EmptyState icon="material-symbols:cloud-off-outline-rounded" title="Не удалось открыть проект" text={failure}>
          <Button variant="tonal" onClick={() => navigate('/')}>К проектам</Button>
        </EmptyState>
      </main>
    );
  }
  if (!project) return null;
  return (
    <ReactFlowProvider>
      <title>{`${project.name} — remppeg`}</title>
      <Shortcuts />
      <main className="relative h-full overflow-hidden">
        <Canvas initialViewport={project.viewport} />
        <TopBar
          projectId={project.id}
          superProjectId={project.superProjectId}
          name={project.name}
          onRename={(name) => setProject({ ...project, name })}
        />
        <SidePanel projectId={project.id} />
        <Inspector projectId={project.id} projectName={project.name} />
        <Welcome />
        <Menus />
        <ModelPicker />
        <RemotionDialog />
      </main>
    </ReactFlowProvider>
  );
}

function Shortcuts() {
  const flow = useReactFlow();
  useEffect(() => {
    let pointer = { x: innerWidth / 2, y: innerHeight / 2 };
    const onPointer = (event: PointerEvent) => {
      pointer = { x: event.clientX, y: event.clientY };
    };
    const onKey = (event: KeyboardEvent) => {
      const command = event.ctrlKey || event.metaKey;
      if (command && event.key === 'Enter') return void run([], false, event.shiftKey);
      const target = event.target as HTMLElement;
      if (target.closest('input:not([type=range]), textarea, select, dialog')) return;
      const key = event.code;
      if (command && key === 'KeyZ') (event.shiftKey ? redo : undo)();
      else if (command && key === 'KeyY') redo();
      else if (command && key === 'KeyD') {
        duplicateNodes(selectedNodes());
      } else if (command && key === 'KeyA') {
        selectAll();
      } else if (command && key === 'KeyG') {
        if (event.shiftKey) ungroupSelected();
        else groupNodes(selectedNodes());
      } else if (!command && (event.key === 'Tab' || event.key === '/')) {
        if (event.key === 'Tab' && target !== document.body && !target.closest('.react-flow')) return;
        openMenu({ type: 'add', at: pointer, end: null });
      } else return;
      event.preventDefault();
    };
    window.addEventListener('pointermove', onPointer);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointermove', onPointer);
      window.removeEventListener('keydown', onKey);
    };
  }, [flow]);
  return null;
}

const PANELS: { id: Panel; icon: string; label: string }[] = [
  { id: 'nodes', icon: 'material-symbols:account-tree-outline-rounded', label: 'Ноды' },
  { id: 'media', icon: 'material-symbols:perm-media-outline-rounded', label: 'Медиа' },
  { id: 'history', icon: 'material-symbols:history-rounded', label: 'Рендеры' },
];

/** M3 navigation rail; the open destination slides out next to it. */
function SidePanel({ projectId }: { projectId: string }) {
  const panel = useUi((state) => state.panel);
  const flow = useReactFlow();
  const middle = () => flow.screenToFlowPosition({ x: innerWidth / 2 - 140, y: innerHeight / 2 - 120 });
  return (
    <div className="pointer-events-none absolute top-20 bottom-44 left-4 z-10 flex items-start gap-2 [&>*]:pointer-events-auto">
      <nav aria-label="Панели" className="flex flex-col gap-1 rounded-3xl bg-surface-container-low px-1 py-2">
        {PANELS.map(({ id, icon, label }) => (
          <button
            key={id}
            type="button"
            aria-pressed={panel === id}
            onClick={() => togglePanel(id)}
            className="group flex w-16 flex-col items-center gap-1 rounded-2xl py-1.5"
          >
            <span
              className={cx(
                'state-layer flex h-8 w-14 items-center justify-center rounded-full',
                panel === id ? 'bg-secondary-container text-on-secondary-container' : 'text-on-surface-variant',
              )}
            >
              <Icon name={icon} size={22} />
            </span>
            <span className={cx('text-small', panel === id ? 'text-on-surface' : 'text-on-surface-variant')}>{label}</span>
          </button>
        ))}
      </nav>
      {panel && (
        <section
          aria-label={PANELS.find(({ id }) => id === panel)!.label}
          className="flex max-h-full w-72 animate-enter flex-col overflow-hidden rounded-3xl bg-surface-container-low"
        >
          <header className="flex items-center justify-between py-2 pr-2 pl-4">
            <h2 className="text-title">{PANELS.find(({ id }) => id === panel)!.label}</h2>
            <IconButton size="sm" icon="material-symbols:close-rounded" label="Закрыть панель" onClick={() => togglePanel(panel)} />
          </header>
          {panel === 'nodes' && (
            <NodeCatalog
              draggable
              onPick={(type) => addNode(type, middle())}
              onBrowse={() => openPicker({ position: middle(), end: null })}
              onUpload={() => openRemotion({ position: middle(), end: null })}
            />
          )}
          {panel === 'media' && <MediaPanel />}
          {panel === 'history' && <HistoryPanel projectId={projectId} />}
        </section>
      )}
    </div>
  );
}

function Welcome() {
  const empty = useEditor((state) => state.nodes.length === 0);
  const picker = useRef<HTMLInputElement>(null);
  const flow = useReactFlow();
  if (!empty) return null;
  return (
    <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
      <div className="pointer-events-auto rounded-3xl bg-surface-container-low">
        <EmptyState
          icon="material-symbols:movie-edit-outline-rounded"
          title="Начните с видео"
          text="Перетащите файл на холст, затем тяните связь от его порта: появится список подходящих нод."
        >
          <Button icon="material-symbols:upload-rounded" onClick={() => picker.current?.click()}>Загрузить</Button>
          <Button
            variant="tonal"
            icon="material-symbols:add-rounded"
            onClick={(event) => openMenu({ type: 'add', at: { x: event.clientX, y: event.clientY }, end: null })}
          >
            Добавить ноду
          </Button>
        </EmptyState>
        <input
          ref={picker}
          type="file"
          multiple
          hidden
          accept="video/*,audio/*,image/*,.mkv"
          onChange={(event) => {
            const at = flow.screenToFlowPosition({ x: innerWidth / 2 - 140, y: innerHeight / 2 - 160 });
            uploadToCanvas(event.target.files ?? [], at);
          }}
        />
      </div>
    </div>
  );
}
