/** Captions as an ASS file: what libass draws, word by word, the way short videos are captioned. */

export interface Word {
  start: number;
  end: number;
  word: string;
}
export interface Transcript {
  language: string;
  segments: { start: number; end: number; text: string; words: Word[] }[];
}

export interface CaptionStyle {
  width: number;
  height: number;
  font: string;
  /** Percent of the shorter side. */
  size: number;
  color: string;
  accent: string;
  look: 'box' | 'color' | 'pop' | 'word';
  position: 'bottom' | 'center' | 'top';
  words: number;
  uppercase: boolean;
}

/** A pause this long, or the end of a sentence, starts a new caption. */
const PAUSE = 0.6;

export function captionGroups(transcript: Transcript, size: number): Word[][] {
  const groups: Word[][] = [];
  let current: Word[] = [];
  const cut = () => {
    if (current.length) groups.push(current);
    current = [];
  };
  for (const word of transcript.segments.flatMap((segment) => segment.words)) {
    if (!word.word) continue;
    const last = current.at(-1);
    if (last && (current.length >= size || word.start - last.end > PAUSE || /[.!?…]$/.test(last.word))) cut();
    current.push(word);
  }
  cut();
  return groups;
}

const time = (seconds: number) => {
  const total = Math.max(0, Math.round(seconds * 100));
  const [h, m, s, c] = [total / 360_000, (total / 6000) % 60, (total / 100) % 60, total % 100].map(Math.floor) as [number, number, number, number];
  const two = (value: number) => String(value).padStart(2, '0');
  return `${h}:${two(m)}:${two(s)}.${two(c)}`;
};
/** `#RRGGBB` → ASS `&HBBGGRR&`. */
const color = (hex: string) => `&H${hex.slice(5, 7)}${hex.slice(3, 5)}${hex.slice(1, 3)}&`.toUpperCase();
/** Braces and backslashes would be read as commands. */
const clean = (text: string) => text.replace(/[{}\\]/g, '').replace(/\s+/g, ' ');

export function buildAss(transcript: Transcript, style: CaptionStyle): string {
  const { width, height } = style;
  const size = Math.round((Math.min(width, height) * style.size) / 100);
  const outline = Math.max(2, Math.round(size * 0.09));
  const alignment = { bottom: 2, center: 5, top: 8 }[style.position];
  // Room for what Instagram draws over the bottom and the top of a reel.
  const margin = Math.round(height * (style.position === 'bottom' ? 0.22 : style.position === 'top' ? 0.12 : 0));
  const side = Math.round(width * 0.08);

  const lines: string[] = [];
  const groups = captionGroups(transcript, style.look === 'word' ? 1 : style.words);
  for (const [g, group] of groups.entries()) {
    const next = groups[g + 1]?.[0]?.start ?? Infinity;
    // A caption stays a moment after its last word, but never into the next one.
    const until = Math.min(group.at(-1)!.end + 0.3, next);
    for (const [i, active] of group.entries()) {
      const from = i === 0 ? active.start : Math.max(active.start, group[i - 1]!.start);
      const to = group[i + 1]?.start ?? until;
      if (to <= from) continue;
      const text = group
        .map((word, j) => {
          const shown = clean(style.uppercase ? word.word.toLocaleUpperCase() : word.word);
          if (style.look === 'word') return `{\\fscx70\\fscy70\\t(0,90,\\fscx112\\fscy112)\\t(90,160,\\fscx100\\fscy100)}${shown}`;
          if (j !== i) return shown;
          if (style.look === 'box') {
            // A thick outline in the accent colour reads as a marker behind the word.
            return `{\\3c${color(style.accent)}\\bord${Math.round(size * 0.22)}\\shad0}${shown}{\\r}`;
          }
          if (style.look === 'pop') {
            return `{\\c${color(style.accent)}\\t(0,80,\\fscx118\\fscy118)\\t(80,160,\\fscx108\\fscy108)}${shown}{\\r}`;
          }
          return `{\\c${color(style.accent)}}${shown}{\\r}`;
        })
        .join(style.look === 'box' ? '\\h\\h' : ' ');
      lines.push(`Dialogue: 0,${time(from)},${time(to)},Caption,,0,0,0,,${text}`);
    }
  }

  return [
    '[Script Info]',
    'ScriptType: v4.00+',
    `PlayResX: ${width}`,
    `PlayResY: ${height}`,
    'WrapStyle: 0',
    'ScaledBorderAndShadow: yes',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: Caption,${style.font},${size},${color(style.color)},${color(style.color)},&H101010&,&H80000000&,-1,0,0,0,100,100,0,0,1,${outline},${Math.round(outline / 2)},${alignment},${side},${side},${margin},1`,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    ...lines,
    '',
  ].join('\n');
}

export function buildSrt(transcript: Transcript): string {
  const stamp = (seconds: number) => {
    const ms = Math.max(0, Math.round(seconds * 1000));
    const two = (value: number) => String(Math.floor(value)).padStart(2, '0');
    return `${two(ms / 3_600_000)}:${two((ms / 60_000) % 60)}:${two((ms / 1000) % 60)},${String(ms % 1000).padStart(3, '0')}`;
  };
  return transcript.segments
    .map((segment, i) => `${i + 1}\n${stamp(segment.start)} --> ${stamp(segment.end)}\n${segment.text}\n`)
    .join('\n');
}
