/**
 * Takes steady noise out of a recording: hiss, a fan, a hum of the room. FFmpeg's `afftdn` does
 * little on its own guess of the noise, so it is shown a pause of the recording to learn it from.
 */
import { defineNode, Param, Port } from '@remppeg/node-sdk';

const RATE = 48000;
/** Seconds of one window the level is measured in, and of the pause the noise is learnt from. */
const WINDOW = 0.5;
/** How far `afftdn` holds the sound back, samples at `RATE`: its hop of 25 ms. */
const DELAY = 1200;
const LIMIT = 'alimiter=limit=0.97:level=false:latency=true';
const FORMAT = [`aresample=${RATE}`, 'aformat=sample_fmts=fltp'];

export interface Pause {
  /** Seconds from the start of the track. */
  start: number;
  /** RMS level, dB. */
  level: number;
}

/**
 * Writes the level of each window of the track into `path`. At the full rate and with the channels
 * apart: hiss lives in the top frequencies, and a lower rate would measure it too quiet.
 */
export const levelFilters = (path: string) => [
  ...FORMAT,
  `asetnsamples=n=${RATE * WINDOW}:p=0`,
  'astats=metadata=1:reset=1',
  `ametadata=mode=print:key=lavfi.astats.Overall.RMS_level:file=${path}`,
];

/**
 * The quietest window, if it is quiet enough to hold nothing but noise. Digital silence teaches
 * nothing, and a track without pauses has only speech or music to learn from.
 */
export function findPause(report: string, duration: number): Pause | null {
  const windows: Pause[] = [];
  for (const [, at, value] of report.matchAll(/pts_time:([\d.]+)\s+lavfi\.astats\.Overall\.RMS_level=(\S+)/g)) {
    const window = { start: Number(at), level: Number(value) };
    // The last window of a track is usually cut short.
    if (Number.isFinite(window.level) && window.level > -90 && window.start + WINDOW <= duration) windows.push(window);
  }
  if (windows.length === 0) return null;
  const loudest = Math.max(...windows.map((window) => window.level));
  const quietest = windows.reduce((best, window) => (window.level < best.level ? window : best));
  return quietest.level <= loudest - 12 ? quietest : null;
}

/** From `[0:a]` to `[a]`, as long as it came and not shifted by a sample. */
export function denoiseGraph(pause: Pause | null, strength: number, rumble: boolean): string[] {
  const input = [...FORMAT, ...(rumble ? ['highpass=f=80'] : [])].join(',');
  // Silence is added at the end for the delay to push out, and as much is cut from the front.
  const tail = `apad=pad_len=${DELAY}`;
  const after = (skip: number) => `atrim=start_sample=${skip},asetpts=PTS-STARTPTS,${LIMIT}[a]`;
  // With nothing to learn from, the filter follows the noise by itself, which takes out less.
  if (!pause) return [`[0:a]${input},${tail},afftdn=nr=${strength}:nf=-40:tn=1,${after(DELAY)}`];

  // A little above what was measured: noise swings, and what peeks over the floor is left in.
  const floor = Math.min(-20, Math.max(-80, pause.level + 6)).toFixed(1);
  const learnt = Math.round(WINDOW * RATE);
  return [
    `[0:a]${input},asplit=2[whole][pick]`,
    // The pause goes in front of the track, is listened to, and is cut off again.
    `[pick]atrim=start=${pause.start}:end=${pause.start + WINDOW},asetpts=PTS-STARTPTS[noise]`,
    `[whole]${tail}[padded]`,
    `[noise][padded]concat=n=2:v=0:a=1,asendcmd=c='0.0 afftdn sn start; ${WINDOW} afftdn sn stop',` +
      `afftdn=nr=${strength}:nf=${floor},${after(learnt + DELAY)}`,
  ];
}

export const DenoiseNode = defineNode({
  id: 'audio.denoise',
  meta: {
    title: 'Noise Reduction',
    category: 'audio',
    icon: 'material-symbols:noise-control-off-rounded',
    description: 'Убирает ровный шум: шипение, вентилятор, гул комнаты. Учится на самой тихой паузе записи (denoise)',
  },
  inputs: { audio: Port.audio({ label: 'Source' }) },
  outputs: { audio: Port.audio({ label: 'Cleaned' }) },
  params: {
    strength: Param.number({
      label: 'Strength', default: 24, min: 3, max: 40, step: 1, unit: 'dB', connectable: true,
      description: 'Насколько тише сделать шум. Слишком много — голос звучит как из-под воды',
    }),
    rumble: Param.boolean({ label: 'Cut rumble below 80 Hz', default: false }),
  },
  async processing({ inputs, params, ctx }) {
    const duration = inputs.audio.info.duration ?? 0;
    const report = ctx.tempFile('.txt');
    await ctx
      .ffmpeg()
      .input(inputs.audio.path)
      .audioFilter(...levelFilters(report))
      .output(ctx.tempFile('.wav'))
      .run({ progress: [0, 30] });
    const pause = findPause(await ctx.readText(report), duration);
    const outPath = ctx.tempFile('.flac');
    await ctx
      .ffmpeg()
      .input(inputs.audio.path)
      .complexFilter(...denoiseGraph(pause, params.strength, params.rumble))
      .map('[a]')
      .expectDuration(duration || null)
      .output(outPath)
      .run({ progress: [30, 100] });
    return { audio: outPath };
  },
});
