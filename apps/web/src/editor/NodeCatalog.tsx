import {
  NODE_CATEGORIES, sourcePorts, targetPorts, type AnyNodeDefinition, type NodeCategory, type NodeMeta,
} from '@remppeg/node-sdk';
import { useState, type DragEvent, type KeyboardEvent } from 'react';
import { useDefinition, useEditor, type LooseEnd } from '../store/editor.ts';
import { cx, Icon } from '../ui/controls.tsx';
import { KIND } from './kinds.ts';

export const NODE_MIME = 'application/x-remppeg-node';

/** A row like any other, only picking it opens the catalogues of neural networks. */
const BROWSE: { id: string; meta: NodeMeta } = {
  id: 'browse-models',
  meta: {
    title: 'Модели из каталогов…',
    category: 'ai',
    icon: 'material-symbols:neurology-outline-rounded',
    description: 'fal.ai, Replicate, Hugging Face, ApiPass и Tooken: любая модель становится нодой',
  },
};

/** The other row that is not a node: an archive becomes one. */
const UPLOAD: typeof BROWSE = {
  id: 'upload-remotion',
  meta: {
    title: 'Проект Remotion…',
    category: 'remotion',
    icon: 'material-symbols:upload-rounded',
    description: 'Загрузить zip с проектом Remotion: он станет нодой. Здесь же промпт, как его подготовить',
  },
};

/** Nodes that could take the other end of a loose link; all of them when there is none. */
function useCandidates(end: LooseEnd | null): AnyNodeDefinition[] {
  const type = useEditor((state) => state.nodes.find((node) => node.id === end?.node)?.data.type);
  const from = useDefinition(type);
  const all = useEditor((state) => state.definitions);
  if (!end || !from) return [...all];
  if (end.type === 'source') {
    const kind = sourcePorts(from).find((port) => port.handle === end.handle)?.kind;
    return all.filter((node) => targetPorts(node).some((port) => kind && port.accepts.includes(kind)));
  }
  const accepts = targetPorts(from).find((port) => port.handle === end.handle)?.accepts ?? [];
  return all.filter((node) => sourcePorts(node).some((port) => accepts.includes(port.kind)));
}

/** Searchable node list, shared by the side panel and the context menu. */
export function NodeCatalog({ end = null, autoFocus = false, draggable = false, onPick, onBrowse, onUpload }: {
  end?: LooseEnd | null;
  autoFocus?: boolean;
  draggable?: boolean;
  onPick(type: string): void;
  /** Opens the catalogues of neural networks. */
  onBrowse(): void;
  onUpload(): void;
}) {
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const candidates = useCandidates(end);
  const words = query.trim().toLowerCase().split(/\s+/);
  const matches = ({ id, meta }: typeof BROWSE) => {
    const text = `${meta.title} ${meta.description} ${id} ${NODE_CATEGORIES[meta.category].label}`.toLowerCase();
    return words.every((word) => text.includes(word));
  };
  const nodesFound = candidates.filter(matches);
  const nothing = nodesFound.length === 0 && !matches(BROWSE) && !matches(UPLOAD);
  // A search that found no node may be for a model or a project that is not added yet.
  const found = [...nodesFound, ...[BROWSE, UPLOAD].filter((row) => nodesFound.length === 0 || matches(row))];
  const groups = (Object.keys(NODE_CATEGORIES) as NodeCategory[])
    .map((category) => ({ category, nodes: found.filter((node) => node.meta.category === category) }))
    .filter((group) => group.nodes.length > 0);
  const ordered = groups.flatMap((group) => group.nodes);

  const pick = (id: string) => (id === BROWSE.id ? onBrowse() : id === UPLOAD.id ? onUpload() : onPick(id));

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Enter' && ordered[active]) pick(ordered[active].id);
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    const next = (active + (event.key === 'ArrowDown' ? 1 : -1) + ordered.length) % Math.max(1, ordered.length);
    setActive(next);
    document.getElementById(`catalog-${ordered[next]?.id}`)?.scrollIntoView({ block: 'nearest' });
  };

  return (
    <div className="flex min-h-0 flex-col" onKeyDown={onKeyDown}>
      <div className="relative m-2 mb-1 shrink-0">
        <Icon name="material-symbols:search-rounded" className="absolute top-1/2 left-3 -translate-y-1/2 text-on-surface-variant" />
        <input
          type="search"
          autoFocus={autoFocus}
          placeholder="Найти ноду"
          aria-label="Найти ноду"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setActive(0);
          }}
          className="h-10 w-full rounded-full bg-surface-container-highest pr-3 pl-10 outline-none placeholder:text-on-surface-variant focus:ring-2 focus:ring-primary"
        />
      </div>
      <div className="min-h-0 overflow-y-auto pb-2">
        {nothing && <p className="px-4 pt-6 pb-2 text-center text-on-surface-variant">Ничего не нашлось</p>}
        {groups.map(({ category, nodes }) => (
          <section key={category}>
            <h4 className="px-4 pt-3 pb-1 text-small text-outline">{NODE_CATEGORIES[category].label}</h4>
            {nodes.map((node) => (
              <button
                key={node.id}
                id={`catalog-${node.id}`}
                type="button"
                title={node.meta.description}
                draggable={draggable && node !== BROWSE && node !== UPLOAD}
                onDragStart={(event: DragEvent) => {
                  event.dataTransfer.setData(NODE_MIME, node.id);
                  event.dataTransfer.effectAllowed = 'copy';
                }}
                onPointerMove={() => setActive(ordered.indexOf(node))}
                onClick={() => pick(node.id)}
                className={cx(
                  'flex h-10 w-full items-center gap-3 px-4 text-left text-label',
                  ordered[active] === node && 'bg-on-surface/8',
                )}
              >
                <span style={{ color: KIND[('outputs' in node ? sourcePorts(node as AnyNodeDefinition)[0]?.kind : null) ?? 'video'].color }}>
                  <Icon name={node.meta.icon} />
                </span>
                <span className="truncate">{node.meta.title}</span>
              </button>
            ))}
          </section>
        ))}
      </div>
    </div>
  );
}
