import type { ScenePoint } from '@remppeg/node-sdk';
import { useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react';
import { definitionOf, useEditor } from '../store/editor.ts';
import { cx } from '../ui/controls.tsx';

const clamp = (value: number) => Math.round(Math.min(100, Math.max(0, value)) * 10) / 10;

const ARROWS: Record<string, readonly [number, number]> = {
  ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1],
};

/** The nine usual places, a little inside the frame. */
const PLACES = [
  ['Слева сверху', 10, 10], ['Сверху', 50, 10], ['Справа сверху', 90, 10],
  ['Слева', 10, 50], ['Центр', 50, 50], ['Справа', 90, 50],
  ['Слева снизу', 10, 90], ['Снизу', 50, 90], ['Справа снизу', 90, 90],
] as const;

/** A point of the frame, in percent of it: clicked on the frame itself or taken from the usual places. */
export function PointControl({ nodeId, sampleFrom, partner, value, onChange }: {
  nodeId: string | null;
  sampleFrom: string;
  /** The parameter that holds the other end of a line, drawn along. */
  partner: string | undefined;
  value: ScenePoint;
  onChange(point: ScenePoint): void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  // Where the slider was put; until then the middle, as the first frame of a video is often an empty one.
  const [picked, setPicked] = useState<number>();
  const source = useEditor(({ edges, states }) => {
    const edge = edges.find((edge) => edge.target === nodeId && edge.targetHandle === `in:${sampleFrom}`);
    if (!edge?.sourceHandle) return;
    return states[edge.source]?.outputs?.[edge.sourceHandle.slice('out:'.length)];
  });
  const other = useEditor((state) => {
    const node = partner ? state.nodes.find((node) => node.id === nodeId) : undefined;
    return node && ((node.data.params[partner!] ?? definitionOf(node)?.params[partner!]?.default) as ScenePoint | undefined);
  });

  const media = source && 'info' in source ? source : undefined;
  const url = media && (media.previewUrl ?? media.url);
  const duration = media?.info.duration ?? 0;
  const ratio = media?.info.width && media.info.height ? media.info.width / media.info.height : 9 / 16;
  const time = picked ?? duration / 2;

  const place = (event: PointerEvent) => {
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
    const frame = box.current!.getBoundingClientRect();
    onChange({ x: clamp(((event.clientX - frame.left) / frame.width) * 100), y: clamp(((event.clientY - frame.top) / frame.height) * 100) });
  };
  const step = (event: KeyboardEvent) => {
    const arrow = ARROWS[event.key];
    if (!arrow) return;
    event.preventDefault();
    event.stopPropagation();
    const size = event.shiftKey ? 5 : 0.5;
    onChange({ x: clamp(value.x + arrow[0] * size), y: clamp(value.y + arrow[1] * size) });
  };

  return (
    <div className="nodrag nopan flex w-full flex-col items-center gap-2">
      <div
        ref={box}
        role="application"
        tabIndex={0}
        aria-label={`Точка: ${value.x}% слева, ${value.y}% сверху. Стрелки двигают`}
        onKeyDown={step}
        onPointerDown={(event) => {
          event.currentTarget.setPointerCapture(event.pointerId);
          place(event);
        }}
        onPointerMove={place}
        style={{ aspectRatio: ratio, width: `min(100%, ${Math.round(320 * ratio)}px)` }}
        className="relative cursor-crosshair touch-none overflow-hidden rounded-xl bg-surface-container-highest select-none"
      >
        {url && media.kind === 'video' && (
          <video
            ref={video}
            key={url}
            src={url}
            muted
            playsInline
            preload="auto"
            onLoadedMetadata={(event) => { event.currentTarget.currentTime = time; }}
            className="pointer-events-none size-full object-fill"
          />
        )}
        {url && media.kind === 'image' && <img src={url} alt="" draggable={false} className="pointer-events-none size-full object-fill" />}
        {!url && <span className="absolute inset-0 flex items-center justify-center p-2 text-center text-small text-outline">Кадр появится после рендера входа</span>}
        {other && (
          <>
            <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden className="pointer-events-none absolute inset-0 size-full">
              <path d={`M${other.x} ${other.y}L${value.x} ${value.y}`} className="stroke-primary" strokeWidth={2} vectorEffect="non-scaling-stroke" />
            </svg>
            <span aria-hidden style={{ left: `${other.x}%`, top: `${other.y}%` }} className="pointer-events-none absolute size-2 -translate-1/2 rounded-full bg-primary" />
          </>
        )}
        <span
          aria-hidden
          style={{ left: `${value.x}%`, top: `${value.y}%` }}
          className="pointer-events-none absolute size-4 -translate-1/2 rounded-full border-2 border-white bg-primary shadow-lg"
        />
      </div>
      {media?.kind === 'video' && duration > 0 && (
        <input
          type="range"
          aria-label="Кадр, на котором выбирать точку"
          className="slider"
          min={0}
          max={duration}
          step={0.05}
          value={time}
          style={{ '--fill': `${(time / duration) * 100}%` } as CSSProperties}
          onChange={(event) => {
            setPicked(event.target.valueAsNumber);
            if (video.current) video.current.currentTime = event.target.valueAsNumber;
          }}
        />
      )}
      <div className="grid grid-cols-3 gap-1" role="group" aria-label="Обычные места">
        {PLACES.map(([name, x, y]) => (
          <button
            key={name}
            type="button"
            title={name}
            aria-label={name}
            aria-pressed={value.x === x && value.y === y}
            onClick={() => onChange({ x, y })}
            className={cx(
              'state-layer flex h-6 w-10 items-center justify-center rounded-md',
              value.x === x && value.y === y ? 'bg-primary text-on-primary' : 'bg-secondary-container text-on-secondary-container',
            )}
          >
            <span className="size-1.5 rounded-full bg-current" />
          </button>
        ))}
      </div>
    </div>
  );
}
