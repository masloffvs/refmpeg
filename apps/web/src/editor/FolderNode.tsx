import { isMediaKind } from '@remppeg/node-sdk';
import type { NodeStateDTO } from '@remppeg/protocol';
import { useUpdateNodeInternals, type NodeProps } from '@xyflow/react';
import { useEffect } from 'react';
import { realEnd, type FolderNode as Folder, type FolderPort } from '../lib/folders.ts';
import { renameFolder, toggleFolder, useEditor } from '../store/editor.ts';
import { openMenu, renaming, useUi } from '../store/ui.ts';
import { cx, Icon, IconButton, LinearProgress } from '../ui/controls.tsx';
import { PortRow, StatusChip } from './NodeCard.tsx';

/** What the folder is busy with, told by the one node that matters most. */
function worst(states: Record<string, NodeStateDTO>, members: readonly string[]): NodeStateDTO | undefined {
  const found = members.flatMap((id) => states[id] ?? []);
  for (const status of ['error', 'processing', 'queued', 'waiting'] as const) {
    const state = found.find((candidate) => candidate.status === status);
    if (state) return state;
  }
  // Done only when nothing inside is left to render.
  return found.some((state) => state.status === 'idle') ? undefined : found[0];
}

export function FolderNode({ id, data }: NodeProps<Folder>) {
  return data.collapsed ? <Collapsed id={id} data={data} /> : <Frame id={id} data={data} />;
}

/** An open folder: a field behind its nodes. Only its title bar catches the pointer. */
function Frame({ id, data }: { id: string; data: Folder['data'] }) {
  return (
    <div
      style={{ width: data.width, height: data.height }}
      className="rounded-4xl border-2 border-dashed border-primary/35 bg-primary/5"
    >
      <Title id={id} data={data} />
    </div>
  );
}

function Collapsed({ id, data }: { id: string; data: Folder['data'] }) {
  const state = useEditor((s) => worst(s.states, data.members));
  const issue = useEditor((s) => data.members.map((member) => s.issues[member]?.[0]).find(Boolean));
  const thumb = useEditor((s) => {
    for (const { handle } of data.outputs) {
      const [node, port] = realEnd(id, handle);
      const artifact = (s.states[node]?.outputs ?? s.previews[node])?.[port.slice(4)];
      if (artifact && isMediaKind(artifact.kind) && artifact.kind !== 'audio' && 'thumbUrl' in artifact) {
        return artifact.thumbUrl;
      }
    }
    return undefined;
  });
  // The ports change without the card changing its size, which React Flow would not notice.
  const update = useUpdateNodeInternals();
  const handles = [...data.inputs, ...data.outputs].map((port) => port.handle).join('|');
  useEffect(() => update(id), [id, handles, update]);

  const row = (side: 'left' | 'right') => (port: FolderPort) => (
    <PortRow
      key={port.handle}
      side={side}
      node={id}
      handle={port.handle}
      kind={port.kind}
      accepts={port.accepts}
      linked={port.linked}
      label={port.label}
      muted={!port.linked}
    />
  );
  return (
    <article className="folder-card w-80 rounded-3xl border-2 border-dashed border-primary/50 bg-surface-container">
      <Title id={id} data={data} status={<StatusChip state={state} issue={issue} />} />
      {thumb && (
        <div className="node-drag px-2">
          <img src={thumb} alt="" draggable={false} decoding="async" className="aspect-video w-full rounded-2xl bg-surface-container-lowest object-contain" />
        </div>
      )}
      {state?.status === 'processing' && (
        <div className="px-3 pt-2">
          <LinearProgress value={state.job?.progress ?? 0} />
        </div>
      )}
      <div className="flex justify-between gap-4 pt-1.5 pb-2.5">
        <ul className="min-w-0">{data.inputs.map(row('left'))}</ul>
        <ul className="min-w-0">{data.outputs.map(row('right'))}</ul>
      </div>
    </article>
  );
}

function Title({ id, data, status }: { id: string; data: Folder['data']; status?: React.ReactNode }) {
  const editing = useUi((s) => s.renaming === id);
  return (
    <header
      className="node-drag flex cursor-grab items-center gap-2 px-3 pt-1.5 pb-1.5 active:cursor-grabbing"
      onDoubleClick={() => renaming(id)}
    >
      <Icon name="material-symbols:folder-outline-rounded" className="shrink-0 text-primary" />
      {editing ? (
        <input
          autoFocus
          defaultValue={data.name}
          aria-label="Название папки"
          maxLength={80}
          onFocus={(event) => event.target.select()}
          onBlur={(event) => {
            renameFolder(id, event.target.value);
            renaming(null);
          }}
          onKeyDown={(event) => {
            event.stopPropagation();
            if (event.key === 'Escape') event.currentTarget.value = data.name;
            if (event.key === 'Enter' || event.key === 'Escape') event.currentTarget.blur();
          }}
          className="nodrag nopan min-w-0 grow rounded-lg bg-surface-container-highest px-2 py-1 text-title outline-primary"
        />
      ) : (
        <h3 className="min-w-0 grow truncate text-title">{data.name}</h3>
      )}
      <span className="shrink-0 text-small text-outline">{data.members.length}</span>
      {status}
      <IconButton
        size="sm"
        className="nodrag"
        icon={data.collapsed ? 'material-symbols:expand-content-rounded' : 'material-symbols:collapse-content-rounded'}
        label={data.collapsed ? 'Развернуть папку' : 'Свернуть папку'}
        onClick={() => toggleFolder(id)}
      />
      <IconButton
        size="sm"
        className="nodrag"
        icon="material-symbols:more-vert"
        label="Действия с папкой"
        onClick={(event) => openMenu({ type: 'folder', at: { x: event.clientX, y: event.clientY }, folderId: id })}
      />
    </header>
  );
}
