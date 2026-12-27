/**
 * RGB perspective bounce: the picture tilts and flies off, the next one flies in after it and
 * bounces into place, the colours coming apart on the way. Made of the fast filters of ffmpeg: a
 * mirrored tiling, a crop that travels over it for each colour, a perspective and a blur.
 */
export const DIRECTIONS = {
  left: { label: 'влево', x: 1, y: 0 },
  right: { label: 'вправо', x: -1, y: 0 },
  up: { label: 'вверх', x: 0, y: 1 },
  down: { label: 'вниз', x: 0, y: -1 },
  'up-left': { label: 'вверх и влево', x: 1, y: 1 },
  'up-right': { label: 'вверх и вправо', x: -1, y: 1 },
  'down-left': { label: 'вниз и влево', x: 1, y: -1 },
  'down-right': { label: 'вниз и вправо', x: -1, y: -1 },
} as const;
export type Direction = keyof typeof DIRECTIONS;

export const BOUNCE_SECONDS = 0.8;

export interface Bounce {
  direction: Direction;
  width: number;
  height: number;
  /** First frame of the window around the cut, and how many frames it has. */
  from: number;
  frames: number;
  /** 0..1. */
  strength: number;
}

/** Chains that take `[cut]` and give `[bounced]`, the same frames with the window worked over. */
export function bounceChains({ direction, width, height, from, frames, strength }: Bounce): string[] {
  const { x, y } = DIRECTIONS[direction];
  const to = from + frames;
  // How far through the window, by the number of the frame.
  const u = (n: string) => `clip(${n}/${Math.max(1, frames - 1)},0,1)`;
  // The shift in screens, speeding up and then overshooting back. +1 just before the cut and -1
  // just after it show the same mirrored picture, so the two sides join.
  const shift = (n: string) => `if(lt(${u(n)},0.5),pow(2*${u(n)},3),2.7*pow(2*${u(n)}-2,3)+1.7*pow(2*${u(n)}-2,2))`;
  // How much of the split and the tilt there is right now.
  const swell = (n: string) => `pow(sin(PI*${u(n)}),2)`;

  const chains = [
    '[cut]split=3[head0][mid0][tail0]',
    `[head0]trim=end_frame=${from},setpts=PTS-STARTPTS[head]`,
    `[tail0]trim=start_frame=${to},setpts=PTS-STARTPTS[tail]`,
  ];
  // A mirrored tiling three screens long, along the axes the picture travels.
  let tiled = `[mid0]trim=start_frame=${from}:end_frame=${to},setpts=PTS-STARTPTS`;
  if (x) {
    chains.push(`${tiled},split=3[x0][x1][x2]`, '[x1]hflip[x1f]');
    tiled = '[x0][x1f][x2]hstack=inputs=3';
  }
  if (y) {
    chains.push(`${tiled},split=3[y0][y1][y2]`, '[y1]vflip[y1f]');
    tiled = '[y0][y1f][y2]vstack=inputs=3';
  }
  chains.push(`${tiled},extractplanes=r+g+b[r0][g0][b0]`);
  // One window into the tiling for each colour, a little apart while the picture moves.
  for (const [plane, split] of [['g', 0], ['b', -1], ['r', 1]] as const) {
    const travel = `(${shift('n')}+${(split * 0.035 * strength).toFixed(4)}*${swell('n')})`;
    const left = x ? `'mod((${x})*${travel}*${width},${2 * width})'` : '0';
    const top = y ? `'mod((${y})*${travel}*${height},${2 * height})'` : '0';
    chains.push(`[${plane}0]crop=${width}:${height}:${left}:${top}:exact=1[${plane}1]`);
  }

  // The side the picture flies towards comes closer: a source quad with that edge made shorter.
  const inset = `${(0.12 * strength).toFixed(3)}*${swell('on')}`;
  const corner = (on: boolean, value: string, other: string) => (on ? `'${value}'` : other);
  const perspective = [
    `x0=${corner(y > 0, `W*${inset}`, '0')}`,
    `y0=${corner(x > 0, `H*${inset}`, '0')}`,
    `x1=${corner(y > 0, `W*(1-${inset})`, 'W')}`,
    `y1=${corner(x < 0, `H*${inset}`, '0')}`,
    `x2=${corner(y < 0, `W*${inset}`, '0')}`,
    `y2=${corner(x > 0, `H*(1-${inset})`, 'H')}`,
    `x3=${corner(y < 0, `W*(1-${inset})`, 'W')}`,
    `y3=${corner(x < 0, `H*(1-${inset})`, 'H')}`,
  ].join(':');
  // Motion blur where the picture moves fastest, around the cut.
  const blur = (part: number, amount: number) => {
    const size = Math.max(2, Math.round(Math.min(width, height) * amount * strength));
    const middle = (frames - 1) / 2;
    const window = `between(n,${Math.round(middle - frames * part)},${Math.round(middle + frames * part)})`;
    const filter = x && y
      ? `dblur=angle=${x * y > 0 ? 45 : 135}:radius=${size}`
      : `avgblur=sizeX=${x ? size : 1}:sizeY=${y ? size : 1}`;
    return `${filter}:enable='${window}'`;
  };
  chains.push(
    `[g1][b1][r1]mergeplanes=0x001020:gbrp,perspective=${perspective}:sense=source:eval=frame,`
      + `${blur(0.22, 0.015)},${blur(0.1, 0.025)},setsar=1[mid]`,
    '[head]setsar=1[head1]',
    '[tail]setsar=1[tail1]',
    '[head1][mid][tail1]concat=n=3:v=1:a=0[bounced]',
  );
  return chains;
}
