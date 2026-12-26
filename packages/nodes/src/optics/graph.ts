/** A lens as an FFmpeg filter graph: from `[0:v]` to `[v]`, in the order light meets the camera. */
import { even } from '../filters.ts';
import type { LensProfile } from './profile.ts';

/** Coefficients of `lenscorrection`, where r is the distance from the middle, 1 in a corner. */
export const radial = (distortion: number) => ({ k1: (distortion / 100) * 0.26, k2: (distortion / 100) * 0.07 });

/**
 * A barrel shows past the edge of the picture in its corners. This is the share of the result that
 * is free of that: the largest c for which a corner at c still looks inside the frame.
 */
export function inside(distortion: number): number {
  const { k1, k2 } = radial(distortion);
  if (k1 <= 0) return 1;
  let [low, high] = [0, 1];
  for (let i = 0; i < 40; i++) {
    const c = (low + high) / 2;
    if (c * (1 + k1 * c ** 2 + k2 * c ** 4) > 1) high = c;
    else low = c;
  }
  return low;
}

const n = (value: number) => value.toFixed(4);

export function lensGraph(lens: LensProfile, width: number, height: number, fps: number): string[] {
  const chains: string[] = [];
  // Sizes of blurs are given for a 1080p picture.
  const unit = Math.min(width, height) / 1080;
  let at = 'in';
  let step = 0;
  const then = (filters: string) => {
    const next = `s${++step}`;
    chains.push(`[${at}]${filters}[${next}]`);
    at = next;
  };
  chains.push(`[0:v]fps=${fps},scale=${width}:${height},setsar=1,format=gbrp[in]`);

  if (lens.softness > 0) {
    // Clear in the middle, the blurred copy takes over towards the corners. One frame of mask is
    // enough: the merge goes on showing it, and ends with the picture.
    const far = `255*clip((hypot(X-W/2,Y-H/2)/hypot(W/2,H/2)-0.35)/0.65,0,1)`;
    chains.push(
      `color=c=black:s=${width}x${height}:r=${fps}:d=1,format=gbrp,geq=r='${far}':g='${far}':b='${far}',trim=end_frame=1[mask]`,
      `[${at}]split[sharp][toblur]`,
      `[toblur]gblur=sigma=${n((lens.softness / 100) * 9 * unit)}[blurred]`,
      `[sharp][blurred][mask]maskedmerge[soft]`,
    );
    at = 'soft';
  }

  /** Each colour of the result is its share of `tint`, of the colour it was or of the brightness. */
  const paint = ([r, g, b]: [number, number, number], gray: boolean) =>
    gray
      ? `colorchannelmixer=${[['r', r], ['g', g], ['b', b]].flatMap(([to, share]) => ['r', 'g', 'b'].map((from) => `${to}${from}=${n((share as number) / 3)}`)).join(':')}`
      : `colorchannelmixer=rr=${r}:gg=${g}:bb=${b}`;

  /** Bright places, spread by `blur`, coloured and laid back over the picture. */
  const spill = (name: string, threshold: number, blur: string, colour: string, opacity: number) => {
    chains.push(
      `[${at}]split[${name}a][${name}b]`,
      // Small while it is blurred: it looks the same and costs a sixteenth.
      `[${name}b]scale=${even(width / 4)}:${even(height / 4)},colorlevels=rimin=${threshold}:gimin=${threshold}:bimin=${threshold},${blur},${colour},scale=${width}:${height},setsar=1,format=gbrp[${name}c]`,
      `[${name}a][${name}c]blend=all_mode=screen:all_opacity=${n(opacity)},format=gbrp[${name}]`,
    );
    at = name;
  };
  if (lens.glow > 0) {
    spill('glow', 0.6, `gblur=sigma=${n(10 * unit)}`, paint(lens.warmGlow ? [1, 0.62, 0.38] : [1, 1, 1], false), lens.glow / 100);
  }
  if (lens.flare > 0) {
    spill('flare', 0.82, `gblur=sigma=${n(width / 34)}:sigmaV=0.6,colorlevels=romax=1:rimax=0.35:gimax=0.35:bimax=0.35`, paint([0.3, 0.55, 1], true), lens.flare / 100);
  }

  const fringe = (lens.fringe / 100) * 0.008;
  if (Math.round(width * fringe) >= 1) {
    // Each colour is bent a little differently: red is magnified most, blue not at all.
    const grow = (share: number) => `scale=${even(width * (1 + fringe * share))}:${even(height * (1 + fringe * share))}:flags=bicubic,crop=${width}:${height},setsar=1`;
    chains.push(
      // The planes come out as red, green, blue, whatever order they are asked in.
      `[${at}]extractplanes=r+g+b[r0][g0][b0]`,
      `[g0]${grow(0.5)}[g1]`,
      `[r0]${grow(1)}[r1]`,
      `[g1][b0][r1]mergeplanes=format=gbrp:map0s=0:map0p=0:map1s=1:map1p=0:map2s=2:map2p=0[fringed]`,
    );
    at = 'fringed';
  }

  if (Math.abs(lens.distortion) >= 0.5) {
    const { k1, k2 } = radial(lens.distortion);
    const share = inside(lens.distortion);
    const cut = share < 1 ? `,crop=${even(width * share)}:${even(height * share)},scale=${width}:${height}:flags=bicubic,setsar=1` : '';
    then(`lenscorrection=k1=${n(k1)}:k2=${n(k2)}:i=bilinear${cut}`);
  }
  if (lens.vignette > 0) then(`vignette=angle=${n((lens.vignette / 100) * 1.15)}`);
  if (lens.resolution < 99.5) {
    const share = Math.max(0.1, lens.resolution / 100);
    then(`scale=${even(width * share)}:${even(height * share)}:flags=bilinear,scale=${width}:${height}:flags=bilinear,setsar=1`);
  }
  then('format=yuv420p');
  if (lens.saturation !== 100 || lens.contrast !== 100) then(`eq=saturation=${n(lens.saturation / 100)}:contrast=${n(lens.contrast / 100)}`);
  if (lens.warmth !== 0) {
    const shift = lens.warmth / 500;
    then(`colorbalance=rm=${n(shift)}:bm=${n(-shift)}:rh=${n(shift / 2)}:bh=${n(-shift / 2)}`);
  }
  if (lens.sharpen > 0) then(`unsharp=5:5:${n((lens.sharpen / 100) * 1.4)}`);
  // Noise of the sensor or the film comes last: nothing after it may sharpen or blur it.
  if (lens.grain > 0) then(`noise=alls=${Math.round(lens.grain * 0.36)}:allf=t`);
  if (lens.bars && width > height * 1.2 && width / height < 2.39) {
    const bar = even((height - width / 2.39) / 2);
    then(`drawbox=x=0:y=0:w=iw:h=${bar}:color=black:t=fill,drawbox=x=0:y=ih-${bar}:w=iw:h=${bar}:color=black:t=fill`);
  }
  chains.push(`[${at}]format=yuv420p[v]`);
  return chains;
}
