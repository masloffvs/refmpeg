/**
 * Building a film out of stretches of clips: each stretch is rendered alone into a file of an exact
 * number of frames, so that the worker never holds a dozen decoders, and the files are joined
 * without encoding the picture again.
 */
import type { MediaFile, ProcessingContext } from '@remppeg/node-sdk';
import { audioChain, fitFilter, type Fit } from '../filters.ts';

export interface Frame {
  width: number;
  height: number;
  fps: number;
  fit: Fit;
}

/** `frames` frames of a clip from `from` seconds on. A clip that ends earlier holds its last frame. */
export async function piece(
  ctx: ProcessingContext,
  clip: MediaFile,
  { from, frames, width, height, fps, fit, progress }: Frame & { from: number; frames: number; progress: [number, number] },
): Promise<string> {
  const outPath = ctx.tempFile('.mov');
  const seconds = frames / fps;
  await ctx
    .ffmpeg()
    .input(clip.path, ...(from > 0 ? ['-ss', from.toFixed(4)] : []))
    .complexFilter(
      `[0:v]${fitFilter(width, height, fit)},fps=${fps},tpad=stop_mode=clone:stop_duration=${seconds.toFixed(3)},`
        + `trim=end_frame=${frames},setpts=PTS-STARTPTS,format=yuv420p[v]`,
      // Sound exactly as long as the picture, or every piece would shift the ones after it.
      `${audioChain(clip, 0, 'sound')};[sound]apad,atrim=duration=${seconds.toFixed(5)}[a]`,
    )
    .map('[v]', '[a]')
    .expectDuration(seconds)
    .output(outPath, { video: 'h264', audio: 'pcm' })
    .run({ progress });
  return outPath;
}

export interface Music {
  file: MediaFile;
  /** Seconds into the music where the film starts. */
  from: number;
  gain: number;
  /** Whether the sound of the clips stays, and whether the music steps back while it speaks. */
  keep: boolean;
  duck: boolean;
}

/** Joins pieces, all made by `piece()` with one frame, and lays the music under them. */
export async function join(
  ctx: ProcessingContext,
  parts: readonly string[],
  seconds: number,
  music: Music | null,
  progress: [number, number],
): Promise<string> {
  const list = await ctx.writeText('.txt', parts.map((path) => `file '${path}'\n`).join(''));
  const outPath = ctx.tempFile('.mp4');
  const command = ctx.ffmpeg().input(list, '-f', 'concat', '-safe', '0');
  if (music) {
    const fade = Math.min(1.5, seconds / 4);
    command.input(music.file.path, '-stream_loop', '-1');
    const track = `[1:a]atrim=start=${music.from.toFixed(3)},asetpts=PTS-STARTPTS,aresample=48000,`
      + `aformat=sample_fmts=fltp:channel_layouts=stereo,atrim=duration=${seconds.toFixed(3)},volume=${music.gain}dB,`
      + `afade=t=out:st=${(seconds - fade).toFixed(3)}:d=${fade.toFixed(3)}`;
    const limit = 'alimiter=limit=0.97:level=false:latency=true';
    if (!music.keep) command.complexFilter(`${track},${limit}[a]`);
    else if (!music.duck) command.complexFilter(`${track}[m]`, `[0:a][m]amix=inputs=2:duration=first:normalize=0,${limit}[a]`);
    else {
      command.complexFilter(
        `${track}[m]`,
        '[0:a]asplit=2[voice][key]',
        '[m][key]sidechaincompress=threshold=0.03:ratio=8:attack=20:release=400[low]',
        `[voice][low]amix=inputs=2:duration=first:normalize=0,${limit}[a]`,
      );
    }
    command.map('0:v', '[a]');
  }
  await command
    .expectDuration(seconds)
    .output(outPath, { video: 'copy', audio: 'aac' })
    .run({ progress });
  return outPath;
}
