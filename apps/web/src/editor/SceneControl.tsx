import type { ScenePoint } from '@remppeg/node-sdk';
import { useRef, type KeyboardEvent, type PointerEvent } from 'react';
import { useEditor } from '../store/editor.ts';
import { cx, Icon } from '../ui/controls.tsx';

const clamp = (value: number) => Math.round(Math.min(1, Math.max(-1, value)) * 100) / 100;

const ARROWS: Record<string, readonly [number, number]> = {
  ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1],
};

/** Where the sources of sound stand around the listener, seen from above. Ahead is up. */
export function SceneControl({ nodeId, sources, value, onChange }: {
  nodeId: string | null;
  sources: readonly string[];
  value: ScenePoint[];
  onChange(points: ScenePoint[]): void;
}) {
  const scene = useRef<HTMLDivElement>(null);
  // A source with nothing connected to it is only kept a place for.
  const connected = useEditor((state) =>
    state.edges.filter((edge) => edge.target === nodeId).map((edge) => edge.targetHandle).join(' '));
  const move = (at: number, x: number, y: number) =>
    onChange(value.map((point, i) => (i === at ? { x: clamp(x), y: clamp(y) } : point)));

  const drag = (at: number, event: PointerEvent) => {
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
    // Proportions of the box on the screen, so that the zoom of the canvas does not matter.
    const box = scene.current!.getBoundingClientRect();
    move(at, ((event.clientX - box.left) / box.width) * 2 - 1, 1 - ((event.clientY - box.top) / box.height) * 2);
  };
  const step = (at: number, event: KeyboardEvent) => {
    const arrow = ARROWS[event.key];
    if (!arrow) return;
    event.preventDefault();
    event.stopPropagation();
    const size = event.shiftKey ? 0.2 : 0.05;
    move(at, value[at]!.x + arrow[0] * size, value[at]!.y + arrow[1] * size);
  };

  return (
    <div className="nodrag nopan relative aspect-square w-full touch-none overflow-hidden rounded-2xl bg-surface-container-highest select-none">
      {/* Kept away from the walls of the box, so that a source at the very edge is still whole. */}
      <div ref={scene} className="absolute inset-4">
        <svg viewBox="-1 -1 2 2" aria-hidden className="absolute inset-0 size-full fill-none stroke-outline-variant" strokeWidth={0.006}>
          {[0.33, 0.66, 0.99].map((radius) => <circle key={radius} r={radius} />)}
          <path d="M-1 0H1M0 -1V1" />
        </svg>
        <span className="absolute top-1.5 left-1/2 -translate-x-1/2 text-small text-outline">впереди</span>
        <span className="absolute bottom-1.5 left-1/2 -translate-x-1/2 text-small text-outline">сзади</span>
        <span title="Слушатель" className="absolute top-1/2 left-1/2 flex size-9 -translate-1/2 items-center justify-center rounded-full bg-secondary-container text-on-secondary-container">
          <Icon name="material-symbols:headphones-rounded" size={20} />
        </span>
        {value.map((point, at) => {
          const name = sources[at]!;
          const used = connected.split(' ').includes(`in:${name}`);
          const letter = name.toUpperCase();
          return (
            <button
              key={name}
              type="button"
              aria-label={`Источник ${letter}: по горизонтали ${point.x}, вперёд ${point.y}`}
              title={used ? `Источник ${letter}` : `Источник ${letter}: не подключён`}
              onPointerDown={(event) => event.currentTarget.setPointerCapture(event.pointerId)}
              onPointerMove={(event) => drag(at, event)}
              onKeyDown={(event) => step(at, event)}
              style={{ left: `${(point.x + 1) * 50}%`, top: `${(1 - point.y) * 50}%` }}
              className={cx(
                'absolute z-10 flex size-8 -translate-1/2 cursor-grab items-center justify-center rounded-full text-label outline-offset-2 active:cursor-grabbing',
                used ? 'bg-port-audio text-surface shadow-lg' : 'border-2 border-dashed border-outline text-outline',
              )}
            >
              {letter}
            </button>
          );
        })}
      </div>
    </div>
  );
}
