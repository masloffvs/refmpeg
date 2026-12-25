/**
 * Encoding on an NVIDIA card. Nodes know nothing about it: they ask for libx264 or libx265, and
 * the worker swaps the encoder when the machine it runs on has one that works.
 */

interface Nvenc {
  encoder: string;
  /** Added to the CRF: at this distance both encoders gave the same PSNR on a Quadro P2000. */
  offset: number;
  options: string[];
}

const NVENC: Record<string, Nvenc> = {
  libx264: { encoder: 'h264_nvenc', offset: 2, options: ['-bf', '2', '-forced-idr', '1'] },
  libx265: { encoder: 'hevc_nvenc', offset: 3, options: [] },
};

/** Encodes a few frames: a card can be visible and still lack a driver or a free session. */
async function works(encoder: string): Promise<boolean> {
  const process = Bun.spawn(
    [
      'ffmpeg', '-v', 'error', '-nostdin', '-f', 'lavfi', '-i', 'color=s=640x360:r=30:d=0.2',
      '-pix_fmt', 'yuv420p', '-c:v', encoder, '-f', 'null', '-',
    ],
    { stdout: 'ignore', stderr: 'ignore', timeout: 20_000, killSignal: 'SIGKILL' },
  );
  return (await process.exited) === 0;
}

const available = new Set<string>();

export async function detectGpu(): Promise<string[]> {
  for (const { encoder } of Object.values(NVENC)) if (await works(encoder)) available.add(encoder);
  return [...available];
}

/** The same command on the card, or null when there is nothing to speed up. */
export function onGpu(args: string[], encoders: ReadonlySet<string> = available): string[] | null {
  const at = args.indexOf('-c:v');
  const nvenc = at < 0 ? undefined : NVENC[args[at + 1]!];
  if (!nvenc || !encoders.has(nvenc.encoder)) return null;

  const result: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const value = args[i + 1]!;
    switch (args[i]) {
      case '-c:v':
        // Without a high maxrate the driver caps the bitrate and high quality is out of reach.
        result.push(
          '-c:v', nvenc.encoder, '-preset', 'p5', '-tune', 'hq', '-rc', 'vbr', '-b:v', '0',
          '-maxrate', '400M', '-bufsize', '800M', '-spatial-aq', '1', ...nvenc.options,
        );
        i++;
        break;
      case '-crf':
        result.push('-cq', String(Number(value) + nvenc.offset));
        i++;
        break;
      case '-preset':
      case '-x265-params':
        i++;
        break;
      default:
        result.push(args[i]!);
    }
  }
  return result;
}
