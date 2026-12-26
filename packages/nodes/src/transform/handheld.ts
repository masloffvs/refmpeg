import { defineNode, Param, Port } from '@remppeg/node-sdk';
import { even } from '../filters.ts';

/**
 * How a person holding a camera moves. Shifts are fractions of the shorter side, angles degrees,
 * `steps` footfalls a second.
 */
const STYLES = {
  calm: { drift: 0.007, angle: 0.3, tremor: 0.0006, bob: 0, sway: 0, steps: 0, pace: 0.7, breathe: 0.006 },
  handheld: { drift: 0.014, angle: 0.6, tremor: 0.0012, bob: 0, sway: 0, steps: 0, pace: 1, breathe: 0.01 },
  walking: { drift: 0.012, angle: 0.8, tremor: 0.002, bob: 0.012, sway: 0.008, steps: 1.9, pace: 1.1, breathe: 0.008 },
  running: { drift: 0.02, angle: 1.6, tremor: 0.004, bob: 0.028, sway: 0.018, steps: 2.8, pace: 1.5, breathe: 0.008 },
} as const;

export interface Handheld {
  style: keyof typeof STYLES;
  amount: number;
  speed: number;
  rotation: number;
  take: number;
}

/** The same numbers for the same take, so that a render can be repeated. */
function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let x = Math.imul(state ^ (state >>> 15), 1 | state);
    x ^= x + Math.imul(x ^ (x >>> 7), 61 | x);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

const n = (value: number) => value.toFixed(5);

/**
 * The four corners of the piece of the picture that is shown in every frame, as expressions of
 * ffmpeg's `perspective`: top left, top right, bottom left, bottom right. Resampling between them
 * moves the picture by parts of a pixel, so that a slow drift does not step.
 */
export function handheldCorners(move: Handheld, width: number, height: number, fps: number): string[] {
  const style = STYLES[move.style];
  const strength = move.amount / 100;
  const unit = Math.min(width, height) * strength;
  const next = random(move.take);
  const time = `(in/${n(fps)})`;

  /** Waves that never line up read as a hand, not as a pendulum. */
  const waves = (amplitude: number, parts: [frequency: number, share: number][]) => ({
    reach: amplitude * parts.reduce((sum, [, share]) => sum + share, 0),
    text: parts
      .map(([frequency, share]) => `${n(amplitude * share)}*sin(${n(2 * Math.PI * frequency * move.speed * style.pace)}*${time}+${n(next() * 2 * Math.PI)})`)
      .join('+'),
  });

  const x = waves(unit * style.drift, [[0.19, 0.6], [0.47, 0.3], [1.13, 0.1]]);
  const y = waves(unit * style.drift, [[0.27, 0.6], [0.61, 0.3], [1.31, 0.1]]);
  const angle = waves((style.angle * (move.rotation / 100) * strength * Math.PI) / 180, [[0.15, 0.65], [0.43, 0.35]]);
  const shake = [waves(unit * style.tremor, [[7.3, 1]]), waves(unit * style.tremor, [[8.9, 1]])] as const;
  const step = n(Math.PI * style.steps * move.speed);
  const phase = n(next() * Math.PI);
  // Each footfall is a sharp dip; the body sways to one side and then to the other.
  const bob = style.steps ? `+${n(unit * style.bob)}*(2*abs(sin(${step}*${time}+${phase}))-1)` : '';
  const sway = style.steps ? `+${n(unit * style.sway)}*sin(${step}*${time}+${phase})` : '';

  const dx = `(${x.text}+${shake[0].text}${sway})`;
  const dy = `(${y.text}+${shake[1].text}${bob})`;
  const turn = `(${angle.text})`;

  // Zoomed in just enough that the furthest shift and turn never show what is beyond the frame.
  const farX = x.reach + shake[0].reach + unit * style.sway;
  const farY = y.reach + shake[1].reach + unit * style.bob;
  const across = Math.min(angle.reach, Math.atan(height / width));
  const along = Math.min(angle.reach, Math.atan(width / height));
  const zoom = 1.002 * Math.max(
    (width * Math.cos(across) + height * Math.sin(across)) / (width - 2 * farX),
    (height * Math.cos(along) + width * Math.sin(along)) / (height - 2 * farY),
  );
  // The distance to what is filmed changes a little too.
  const near = `(1+${n((style.breathe * strength) / 2)}*(1+sin(${n(2 * Math.PI * 0.13 * move.speed)}*${time}+${n(next() * 2 * Math.PI)})))`;
  const half = [`${n(width / 2 / zoom)}/${near}`, `${n(height / 2 / zoom)}/${near}`] as const;

  const corner = (sx: 1 | -1, sy: 1 | -1) => {
    const [across, down] = [`${sx}*${half[0]}`, `${sy}*${half[1]}`];
    return [
      `${n(width / 2)}+${dx}+(${across})*cos(${turn})-(${down})*sin(${turn})`,
      `${n(height / 2)}+${dy}+(${across})*sin(${turn})+(${down})*cos(${turn})`,
    ];
  };
  return [...corner(-1, -1), ...corner(1, -1), ...corner(-1, 1), ...corner(1, 1)];
}

export const HandheldNode = defineNode({
  id: 'video.handheld',
  meta: {
    title: 'Handheld Camera',
    category: 'optics',
    icon: 'material-symbols:video-camera-back-outline-rounded',
    description: 'Камера в руках: кадр всё время чуть плывёт, дрожит и наклоняется, как при живой съёмке',
  },
  inputs: { video: Port.video({ label: 'Source' }) },
  outputs: { video: Port.video({ label: 'Result' }) },
  params: {
    style: Param.select({
      label: 'Style',
      default: 'handheld',
      options: [
        { value: 'calm', label: 'Steady hands' },
        { value: 'handheld', label: 'Handheld' },
        { value: 'walking', label: 'Walking' },
        { value: 'running', label: 'Running' },
      ],
    }),
    amount: Param.number({ label: 'Amount', default: 100, min: 0, max: 300, step: 5, unit: '%', connectable: true }),
    speed: Param.number({ label: 'Speed', default: 1, min: 0.25, max: 3, step: 0.05, unit: '×' }),
    rotation: Param.number({ label: 'Tilt', default: 100, min: 0, max: 200, step: 5, unit: '%' }),
    take: Param.number({
      label: 'Take', default: 1, min: 1, max: 9999, integer: true, slider: false,
      description: 'Другой номер — другой рисунок движения',
    }),
  },
  async processing({ inputs, params, ctx }) {
    const { path, info } = inputs.video;
    const width = even(info.width ?? 1280);
    const height = even(info.height ?? 720);
    const fps = info.fps ?? 30;
    const [x0, y0, x1, y1, x2, y2, x3, y3] = handheldCorners(params, width, height, fps)
      .map((expression) => `'${expression}'`);
    const outPath = ctx.tempFile('.mp4');
    await ctx
      .ffmpeg()
      .input(path)
      .videoFilter(
        `fps=${fps}`,
        `scale=${width}:${height}`,
        `perspective=x0=${x0}:y0=${y0}:x1=${x1}:y1=${y1}:x2=${x2}:y2=${y2}:x3=${x3}:y3=${y3}:interpolation=cubic:eval=frame`,
        'setsar=1',
      )
      .output(outPath, { audio: info.audioCodec === 'aac' ? 'copy' : 'aac' })
      .run();
    return { video: outPath };
  },
});
