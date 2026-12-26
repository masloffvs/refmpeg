import { NODE_CATEGORIES, sourcePorts, targetPorts, type AnyNodeDefinition, type NodeCategory } from '@remppeg/node-sdk';
import { useState, type DragEvent, type KeyboardEvent } from 'react';
import { useDefinition, useEditor, type LooseEnd } from '../store/editor.ts';
import { cx, Icon } from '../ui/controls.tsx';
import { KIND } from './kinds.ts';

export const NODE_MIME = 'application/x-remppeg-node';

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
export function NodeCatalog({ end = null, autoFocus = false, draggable = false, onPick, onBrowse }: {
  end?: LooseEnd | null;
  autoFocus?: boolean;
  draggable?: boolean;
  onPick(type: string): void;
  /** Opens the catalogues of neural networks. */
  onBrowse(): void;
}) {
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const candidates = useCandidates(end);
  const words = query.trim().toLowerCase().split(/\s+/);
  const found = candidates.filter(({ id, meta }) => {
    const text = `${meta.title} ${meta.description} ${id} ${NODE_CATEGORIES[meta.category].label}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });
  const groups = (Object.keys(NODE_CATEGORIES) as NodeCategory[])
    .map((category) => ({ category, nodes: found.filter((node) => node.meta.category === category) }))
    .filter((group) => group.nodes.length > 0);
  const ordered = groups.flatMap((group) => group.nodes);

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Enter' && ordered[active]) onPick(ordered[active].id);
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
      <button
        type="button"
        onClick={onBrowse}
        className="state-layer mx-2 mt-1 flex h-10 shrink-0 items-center gap-3 rounded-full bg-secondary-container px-3 text-left text-label text-on-secondary-container"
      >
        <Icon name="material-symbols:neurology-outline-rounded" />
        <span className="truncate">Модели fal.ai и Replicate…</span>
      </button>
      <div className="min-h-0 overflow-y-auto pb-2">
        {groups.map(({ category, nodes }) => (
          <section key={category}>
            <h4 className="px-4 pt-3 pb-1 text-small text-outline">{NODE_CATEGORIES[category].label}</h4>
            {nodes.map((node) => (
              <button
                key={node.id}
                id={`catalog-${node.id}`}
                type="button"
                title={node.meta.description}
                draggable={draggable}
                onDragStart={(event: DragEvent) => {
                  event.dataTransfer.setData(NODE_MIME, node.id);
                  event.dataTransfer.effectAllowed = 'copy';
                }}
                onPointerMove={() => setActive(ordered.indexOf(node))}
                onClick={() => onPick(node.id)}
                className={cx(
                  'flex h-10 w-full items-center gap-3 px-4 text-left text-label',
                  ordered[active] === node && 'bg-on-surface/8',
                )}
              >
                <span style={{ color: KIND[sourcePorts(node)[0]?.kind ?? 'video'].color }}>
                  <Icon name={node.meta.icon} />
                </span>
                <span className="truncate">{node.meta.title}</span>
              </button>
            ))}
          </section>
        ))}
        {found.length === 0 && (
          <p className="px-4 py-6 text-center text-on-surface-variant">Ничего не нашлось</p>
        )}
      </div>
    </div>
  );
}
