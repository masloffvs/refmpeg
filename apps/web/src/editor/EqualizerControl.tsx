import type { ParamControl as Spec } from '@remppeg/node-sdk';
import { equalizerResponse } from '@remppeg/nodes';
import { useState, type KeyboardEvent, type PointerEvent } from 'react';
import { cx, Icon } from '../ui/controls.tsx';

const WIDTH = 100;
const HEIGHT = 60;
/** Room above and below the limits, so that a handle at the very edge is still whole. */
const PAD = 5;
const CURVE_POINTS = 120;

const hertz = (frequency: number) => (frequency < 1000 ? String(frequency) : `${frequency / 1000}k`);
const decibels = (gain: number) => `${gain > 0 ? '+' : ''}${gain} дБ`;

/** The bands as handles on the curve they make. A drag across the box draws the curve. */
export function EqualizerControl({ id, label, control, value, onChange }: {
  id: string;
  label: string;
  control: Extract<Spec, { type: 'equalizer' }>;
  value: number[];
  onChange(value: number[]): void;
}) {
  const { frequencies, limit, presets } = control;
  const count = frequencies.length;
  const [shown, setShown] = useState<number | null>(null);

  const clamp = (gain: number) => Math.round(Math.min(limit, Math.max(-limit, gain)) * 2) / 2;
  const set = (band: number, gain: number) => {
    const next = clamp(gain);
    if (next !== value[band]) onChange(value.map((old, i) => (i === band ? next : old)));
  };

  // Bands are an octave apart, so equal steps across the box are a logarithmic scale of frequencies.
  const x = (band: number) => ((band + 0.5) / count) * WIDTH;
  const y = (gain: number) => HEIGHT / 2 - (gain / limit) * (HEIGHT / 2 - PAD);
  const curve = Array.from({ length: CURVE_POINTS + 1 }, (_, i) => {
    const across = i / CURVE_POINTS;
    const frequency = frequencies[0]! * 2 ** (across * count - 0.5);
    return `${(across * WIDTH).toFixed(2)},${y(equalizerResponse(value, frequency)).toFixed(2)}`;
  }).join(' ');

  const draw = (event: PointerEvent<HTMLDivElement>) => {
    // Proportions of the box on the screen, so that the zoom of the canvas does not matter.
    const box = event.currentTarget.getBoundingClientRect();
    const band = Math.min(count - 1, Math.max(0, Math.floor(((event.clientX - box.left) / box.width) * count)));
    const down = ((event.clientY - box.top) / box.height) * HEIGHT;
    setShown(band);
    set(band, ((HEIGHT / 2 - down) / (HEIGHT / 2 - PAD)) * limit);
  };
  const step = (band: number, event: KeyboardEvent) => {
    const by = { ArrowUp: 0.5, ArrowRight: 0.5, ArrowDown: -0.5, ArrowLeft: -0.5, PageUp: 3, PageDown: -3 }[event.key];
    if (by === undefined && event.key !== 'Home') return;
    event.preventDefault();
    event.stopPropagation();
    set(band, by === undefined ? 0 : value[band]! + by * (event.shiftKey ? 4 : 1));
  };

  const preset = presets.findIndex((candidate) => candidate.gains.every((gain, i) => gain === value[i]));

  return (
    <div className="nodrag nopan flex w-full flex-col gap-1.5">
      <span className="relative">
        <select
          id={id}
          value={preset}
          onChange={(event) => onChange([...presets[Number(event.target.value)]!.gains])}
          className="h-10 w-full appearance-none rounded-xl bg-surface-container-highest pr-9 pl-3 text-on-surface outline-none ring-outline-variant focus:ring-2 focus:ring-primary"
        >
          {preset < 0 && <option value={-1}>Своя настройка</option>}
          {presets.map((candidate, i) => (
            <option key={candidate.label} value={i}>{candidate.label}</option>
          ))}
        </select>
        <Icon
          name="material-symbols:keyboard-arrow-down-rounded"
          className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-on-surface-variant"
        />
      </span>
      <div className="rounded-2xl bg-surface-container-highest px-2 pt-1.5 pb-1 select-none">
        <div
          role="group"
          aria-label={label}
          onPointerDown={(event) => {
            event.currentTarget.setPointerCapture(event.pointerId);
            draw(event);
          }}
          onPointerMove={(event) => {
            if (event.currentTarget.hasPointerCapture(event.pointerId)) draw(event);
          }}
          onPointerLeave={() => setShown(null)}
          // A double click puts the band back to nothing.
          onDoubleClick={(event) => {
            const box = event.currentTarget.getBoundingClientRect();
            set(Math.min(count - 1, Math.max(0, Math.floor(((event.clientX - box.left) / box.width) * count))), 0);
          }}
          className="relative h-32 w-full cursor-crosshair touch-none"
        >
          <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} preserveAspectRatio="none" aria-hidden className="absolute inset-0 size-full overflow-hidden fill-none">
            <path
              d={frequencies.map((_, i) => `M${x(i)} ${PAD}V${HEIGHT - PAD}`).join('')}
              className="stroke-outline-variant" vectorEffect="non-scaling-stroke"
            />
            <path d={`M0 ${HEIGHT / 2}H${WIDTH}`} className="stroke-outline" strokeDasharray="3 3" vectorEffect="non-scaling-stroke" />
            <polyline points={curve} className="stroke-port-audio" strokeWidth={2} vectorEffect="non-scaling-stroke" />
          </svg>
          {value.map((gain, band) => (
            <span
              key={frequencies[band]}
              role="slider"
              tabIndex={0}
              aria-label={`${hertz(frequencies[band]!)} Гц`}
              aria-orientation="vertical"
              aria-valuemin={-limit}
              aria-valuemax={limit}
              aria-valuenow={gain}
              aria-valuetext={decibels(gain)}
              onKeyDown={(event) => step(band, event)}
              onFocus={() => setShown(band)}
              onBlur={() => setShown(null)}
              style={{ left: `${x(band)}%`, top: `${(y(gain) / HEIGHT) * 100}%` }}
              className={cx(
                'absolute size-3.5 -translate-1/2 rounded-full border-2 border-port-audio outline-offset-2',
                gain === 0 ? 'bg-surface-container-highest' : 'bg-port-audio',
              )}
            />
          ))}
          {shown !== null && (
            <span className="pointer-events-none absolute top-0 left-1/2 -translate-x-1/2 rounded-full bg-surface-container-low px-2 font-mono text-small whitespace-nowrap text-on-surface">
              {hertz(frequencies[shown]!)} Гц: {decibels(value[shown]!)}
            </span>
          )}
        </div>
        <div aria-hidden className="grid text-center font-mono text-[10px] text-outline" style={{ gridTemplateColumns: `repeat(${count}, 1fr)` }}>
          {frequencies.map((frequency) => <span key={frequency}>{hertz(frequency)}</span>)}
        </div>
      </div>
    </div>
  );
}
