/** How the picture changes from frame to frame: where the cuts are and where nothing moves. */
import type { MediaFile, ProcessingContext } from '@remppeg/node-sdk';

export interface Change {
  at: number;
  /** Mean difference from the frame before, 0–255 scaled to 0–100 by ffmpeg's `scdet`. */
  mafd: number;
  /** How unlike the difference is to the one before: high on a cut, low on steady motion. */
  score: number;
}

export function parseChanges(report: string): Change[] {
  const changes: Change[] = [];
  for (const line of report.split('\n')) {
    const time = /pts_time:([\d.]+)/.exec(line);
    if (time) changes.push({ at: Number(time[1]), mafd: 0, score: 0 });
    const value = /^lavfi\.scd\.(mafd|score)=([\d.]+)/.exec(line);
    const last = changes.at(-1);
    if (value && last) last[value[1] as 'mafd' | 'score'] = Number(value[2]);
  }
  return changes;
}

/** Fifteen frames a second, 160 pixels wide: enough to see a cut, cheap for a long video. */
export async function frameChanges(ctx: ProcessingContext, video: MediaFile, progress: [number, number]): Promise<Change[]> {
  const report = ctx.tempFile('.txt');
  await ctx
    .ffmpeg()
    .input(video.path)
    .map('0:v:0')
    .videoFilter('fps=15', 'scale=160:-2', 'format=yuv420p', 'scdet=threshold=10', `metadata=mode=print:file=${report}`)
    .output(ctx.tempFile('.mp4'))
    .run({ progress });
  return parseChanges(await ctx.readText(report));
}

/** The moments where one shot gives way to another, no two closer than `apart` seconds. */
export function shotCuts(changes: readonly Change[], threshold = 10, apart = 0.3): number[] {
  const cuts: number[] = [];
  for (const change of changes) {
    if (change.score >= threshold && change.at >= apart && change.at - (cuts.at(-1) ?? -apart) >= apart) cuts.push(change.at);
  }
  return cuts;
}

/** Stretches of at least `seconds` in which the picture hardly changes. */
export function stillStretches(changes: readonly Change[], seconds: number, motion = 0.6): [number, number][] {
  const found: [number, number][] = [];
  let from: number | null = null;
  for (const [i, change] of changes.entries()) {
    const still = i > 0 && change.mafd < motion;
    if (still) from ??= changes[i - 1]!.at;
    const end = still ? change.at : changes[i - 1]?.at;
    if (from !== null && (!still || i === changes.length - 1)) {
      if (end! - from >= seconds) found.push([from, end!]);
      from = null;
    }
  }
  return found;
}
