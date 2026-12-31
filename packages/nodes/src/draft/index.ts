/**
 * What a draft render puts out in place of a node that pays a provider. Made from the ports of the
 * node alone, with FFmpeg, the local Whisper and a free synthesizer, so it works for any model:
 * a picture is stamped, a video has the mark bouncing over it, speech is read by a robot.
 */
import { NodeError, type AnyNodeDefinition, type MediaFile, type MediaInfo, type ProcessingContext } from '@remppeg/node-sdk';
import { listen } from '../reels/captions.ts';

const MARK = 'DRAFT RENDER';
const BACKGROUND = '0x1c1b22';
const FONT = "font='DejaVu Sans'";
/** Long side of a picture whose node only names its proportions. */
const LONG = 1280;

const even = (value: number) => Math.max(2, Math.round(value / 2) * 2);
const fit = (width: number, height: number, long = 1920): [number, number] => {
  const scale = Math.min(1, long / Math.max(width, height));
  return [even(width * scale), even(height * scale)];
};
const proportions = (x: number, y: number) => fit((LONG * x) / Math.max(x, y), (LONG * y) / Math.max(x, y));

/** The size asked for by the params, in the many ways providers spell it, or that of the source. */
export function draftSize(
  params: Readonly<Record<string, unknown>>,
  source: Pick<MediaInfo, 'width' | 'height'> | undefined,
  fallback: [number, number],
): [number, number] {
  const width = Number(params.width);
  const height = Number(params.height);
  if (width > 0 && height > 0) return fit(width, height);
  for (const [name, value] of Object.entries(params)) {
    if (typeof value !== 'string' || !/aspect|ratio|size|resolution/i.test(name)) continue;
    const exact = /^(\d{2,5})\s*[x×*]\s*(\d{2,5})$/.exec(value);
    if (exact) return fit(Number(exact[1]), Number(exact[2]));
    const ratio = /^(\d{1,2}):(\d{1,2})$/.exec(value);
    if (ratio) return proportions(Number(ratio[1]), Number(ratio[2]));
    const named = /^(portrait|landscape)_(\d+)_(\d+)$/.exec(value);
    if (named) {
      const [long, short] = [Number(named[2]), Number(named[3])].sort((a, b) => b - a) as [number, number];
      return named[1] === 'portrait' ? proportions(short, long) : proportions(long, short);
    }
    if (value === 'square' || value === 'square_hd') return [1024, 1024];
  }
  if (source?.width && source.height) return fit(source.width, source.height);
  return fallback;
}

export function draftSeconds(params: Readonly<Record<string, unknown>>): number {
  for (const [name, value] of Object.entries(params)) {
    if (!/^(duration|duration_seconds|seconds|length|video_length)$/i.test(name)) continue;
    const seconds = parseFloat(String(value));
    if (seconds > 0) return Math.min(60, Math.max(1, seconds));
  }
  return 5;
}

/** What the node was asked to make or to say. */
export function draftWords(inputs: Readonly<Record<string, unknown>>, params: Readonly<Record<string, unknown>>): string {
  const said = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : null);
  for (const name of ['text', 'prompt', 'lyrics', 'script', 'caption']) {
    const found = said(inputs[name]) ?? said(params[name]);
    if (found) return found;
  }
  for (const value of Object.values(inputs)) if (said(value)) return said(value)!;
  for (const [name, value] of Object.entries(params)) if (/prompt|text|lyric/i.test(name) && said(value)) return said(value)!;
  return '';
}

export function wrap(text: string, columns: number, lines: number): string {
  const rows: string[] = [''];
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const row = rows.at(-1)!;
    if (!row) rows[rows.length - 1] = word.slice(0, columns);
    else if (row.length + word.length < columns) rows[rows.length - 1] = `${row} ${word}`;
    else if (rows.length < lines) rows.push(word.slice(0, columns));
    else {
      rows[rows.length - 1] = `${row.slice(0, columns - 1)}…`;
      break;
    }
  }
  return rows.join('\n');
}

const stamp = (width: number, height: number) => {
  const size = Math.max(8, Math.round(Math.min(width / 9, height / 4)));
  return [
    `drawtext=text='${MARK}'`, FONT, `fontsize=${size}`, 'fontcolor=white',
    `borderw=${Math.max(1, Math.round(size / 20))}`, 'bordercolor=black',
    'box=1', 'boxcolor=0x000000@0.55', `boxborderw=${Math.round(size / 3)}`,
    'x=(w-text_w)/2', 'y=(h-text_h)/2',
  ].join(':');
};

/** Under a picture made from nothing: which node it stands for and what it was asked. */
async function about(ctx: ProcessingContext, width: number, height: number, title: string, words: string) {
  const size = Math.max(8, Math.round(Math.min(width, height) / 24));
  const columns = Math.max(12, Math.floor((width * 0.9) / (size * 0.62)));
  const file = await ctx.writeText('.txt', [title, wrap(words, columns, 3)].filter(Boolean).join('\n'));
  return [
    `drawtext=textfile=${file}`, 'expansion=none', FONT, `fontsize=${size}`, 'fontcolor=white@0.8', 'text_align=C',
    'x=(w-text_w)/2', 'y=h*0.94-text_h', `line_spacing=${Math.round(size * 0.3)}`,
  ].join(':');
}

interface Material {
  picture: MediaFile | undefined;
  video: MediaFile | undefined;
  audio: MediaFile | undefined;
  params: Readonly<Record<string, unknown>>;
  words: string;
  title: string;
}

async function draftImage(ctx: ProcessingContext, { picture, video, params, words, title }: Material) {
  const source = picture ?? video;
  const path = ctx.tempFile('.png');
  const command = ctx.ffmpeg();
  let width: number;
  let height: number;
  const filters: string[] = [];
  if (source) {
    [width, height] = fit(source.info.width ?? 1024, source.info.height ?? 1024);
    command.input(source.path);
    filters.push(`scale=${width}:${height}`, stamp(width, height));
  } else {
    [width, height] = draftSize(params, undefined, [1024, 1024]);
    command.generate(`color=c=${BACKGROUND}:s=${width}x${height}`);
    filters.push(stamp(width, height), await about(ctx, width, height, title, words));
  }
  await command.videoFilter(...filters).outputOptions('-frames:v', '1').output(path).run();
  return path;
}

/** The mark flies about and changes colour at every wall, like the logo of an idle DVD player. */
async function draftVideo(ctx: ProcessingContext, { picture, video, audio, params, words, title }: Material) {
  const base = video ?? picture;
  const [width, height] = video
    ? fit(video.info.width ?? 1280, video.info.height ?? 720)
    : draftSize(params, picture?.info, [1280, 720]);
  const seconds = Math.min(600, audio?.info.duration ?? video?.info.duration ?? draftSeconds(params));
  const fps = Math.min(60, Math.round(video?.info.fps ?? 24) || 24);

  const logoWidth = even(Math.min(width * 0.42, (height * 0.6) / 0.48));
  const logoHeight = even(logoWidth * 0.48);
  const roomX = Math.max(1, width - logoWidth);
  const roomY = Math.max(1, height - logoHeight);
  const speedX = Math.round(width * 0.23);
  const speedY = Math.round(height * 0.29);
  const startX = Math.round(roomX * 0.3);
  const startY = Math.round(roomY * 0.6);
  const bounce = (speed: number, start: number, room: number) => `abs(mod(t*${speed}+${start},${2 * room})-${room})`;
  const walls = `floor((t*${speedX}+${startX})/${roomX})+floor((t*${speedY}+${startY})/${roomY})`;
  const word = (text: string, y: number) => {
    const size = Math.round(logoHeight * 0.38);
    return `drawtext=text='${text}':${FONT}:fontsize=${size}:fontcolor=0xff3d7f:borderw=${Math.max(1, Math.round(size / 14))}:bordercolor=black:x=(w-text_w)/2:y=h*${y}-text_h/2`;
  };

  const path = ctx.tempFile('.mp4');
  const command = ctx.ffmpeg();
  const backdrop: string[] = [];
  if (video) {
    // Under a longer sound track, such as new speech for a face, the picture goes round again.
    command.input(video.path, ...(audio ? ['-stream_loop', '-1'] : []));
    backdrop.push(`scale=${width}:${height}`);
  } else if (picture) {
    command.input(picture.path);
    backdrop.push(
      `scale=${width}:${height}:force_original_aspect_ratio=decrease`, `pad=${width}:${height}:-1:-1`,
      'loop=loop=-1:size=1', `setpts=N/${fps}/TB`, `fps=${fps}`,
    );
  } else {
    command.generate(`color=c=${BACKGROUND}:s=${width}x${height}:r=${fps}`);
  }
  if (!base) backdrop.push(await about(ctx, width, height, title, words));
  command.generate(`color=c=black@0.0:s=${logoWidth}x${logoHeight}:r=${fps},format=rgba`);
  if (audio) command.input(audio.path);
  // What comes from nothing gets a silent track: the real model may well answer with sound.
  else if (!video) command.generate('anullsrc=r=48000:cl=stereo');

  await command
    .complexFilter(
      `[0:v]${[...backdrop, 'setsar=1'].join(',')}[base]`,
      `[1:v]${word('DRAFT', 0.3)},${word('RENDER', 0.72)},format=yuva420p,hue=h='75*(${walls})'[logo]`,
      `[base][logo]overlay=x='${bounce(speedX, startX, roomX)}':y='${bounce(speedY, startY, roomY)}',format=yuv420p[v]`,
    )
    .map('[v]', audio || !video ? '2:a:0' : '0:a?')
    .setDuration(seconds)
    .output(path, { crf: 23, fps })
    .run();
  return path;
}

/** Words are read out; without any, the sound that came in is kept and the mark is said over it. */
async function draftAudio(ctx: ProcessingContext, { audio, words }: Material) {
  // Marks such as [laughing] are for a model, not to be read.
  const text = words.replace(new RegExp(`^(${MARK}:\\s*)+`, 'i'), '').replace(/\[[^\]]*\]/g, ' ').trim();
  const keep = !text && audio;
  const voice = await ctx.speak(keep ? 'Draft render.' : `Draft render. ${text}`.slice(0, 10_000));
  const path = ctx.tempFile('.m4a');
  const command = ctx.ffmpeg();
  if (keep) {
    command
      .input(audio.path)
      .input(voice)
      .complexFilter('[0:a:0]aresample=48000[a];[1:a]aresample=48000[b];[a][b]amix=inputs=2:duration=first:normalize=0[out]')
      .map('[out]');
  } else {
    command.input(voice).audioFilter('aresample=48000');
  }
  await command.output(path, { audioBitrate: '128k' }).run();
  return path;
}

/** A transcript costs nothing here: the server has a Whisper of its own. */
async function draftTranscript(ctx: ProcessingContext, audio: MediaFile): Promise<string> {
  try {
    const transcript = await listen(ctx, { audio }, { language: 'auto' });
    return transcript.segments.map((segment) => segment.text.trim()).join(' ');
  } catch (error) {
    if (error instanceof NodeError) return MARK;
    throw error;
  }
}

const isFile = (value: unknown): value is MediaFile => typeof value === 'object' && value !== null && 'path' in value;

export async function standInFor(
  definition: AnyNodeDefinition,
  { inputs, params, ctx }: {
    inputs: Readonly<Record<string, unknown>>;
    params: Readonly<Record<string, unknown>>;
    ctx: ProcessingContext;
  },
): Promise<Record<string, string | number>> {
  const files = Object.values(inputs).filter(isFile);
  const material: Material = {
    picture: files.find((file) => file.kind === 'image'),
    video: files.find((file) => file.kind === 'video'),
    audio: files.find((file) => file.kind === 'audio'),
    params,
    words: draftWords(inputs, params),
    title: definition.meta.title,
  };
  const ports = Object.entries(definition.outputs);
  const onlyWords = ports.every(([, port]) => port.kind === 'string' || port.kind === 'number');
  const made = new Map<string, Promise<string>>();
  const once = (kind: string, make: () => Promise<string>) => {
    if (!made.has(kind)) made.set(kind, make());
    return made.get(kind)!;
  };

  const result: Record<string, string | number> = {};
  // One command at a time: the progress of the node is that of the file being made.
  for (const [name, port] of ports) {
    switch (port.kind) {
      case 'image':
        result[name] = await once('image', () => draftImage(ctx, material));
        break;
      case 'video':
        result[name] = await once('video', () => draftVideo(ctx, material));
        break;
      case 'audio':
        result[name] = await once('audio', () => draftAudio(ctx, material));
        break;
      case 'string':
        result[name] = onlyWords && material.audio
          ? await once('string', () => draftTranscript(ctx, material.audio!))
          : onlyWords && material.words ? `${MARK}: ${material.words}` : MARK;
        break;
      default:
        result[name] = Number(params.seed) || 0;
    }
  }
  return result;
}
