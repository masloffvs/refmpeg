/**
 * What makes one camera look unlike another, in numbers that can be turned by hand. These are
 * looks chosen by eye after what each camera is known for, not measurements of real lenses.
 */
export interface LensProfile {
  /** Barrel when positive, pincushion when negative, −50…100. */
  distortion: number;
  /** Colour fringes towards the edges, 0…100. */
  fringe: number;
  vignette: number;
  /** Blur that grows towards the edges. */
  softness: number;
  /** Light spilling around bright places. */
  glow: number;
  /** Red-orange glow of film and old glass instead of a neutral one. */
  warmGlow: boolean;
  /** Blue horizontal streaks from bright places, as anamorphic glass gives. */
  flare: number;
  /** How much of the detail the camera keeps, 10…100. */
  resolution: number;
  grain: number;
  warmth: number;
  saturation: number;
  contrast: number;
  sharpen: number;
  /** Black bars of cinema, added to horizontal pictures only. */
  bars: boolean;
}

export const NEUTRAL: LensProfile = {
  distortion: 0, fringe: 0, vignette: 0, softness: 0, glow: 0, warmGlow: false, flare: 0,
  resolution: 100, grain: 0, warmth: 0, saturation: 100, contrast: 100, sharpen: 0, bars: false,
};

const lens = (changes: Partial<LensProfile>): LensProfile => ({ ...NEUTRAL, ...changes });

export const PRESETS = {
  'iphone-main': ['iPhone, основная 1×', lens({ distortion: 3, fringe: 4, vignette: 12, softness: 6, glow: 8, grain: 4, warmth: 6, saturation: 112, contrast: 107, sharpen: 45 })],
  'iphone-ultrawide': ['iPhone, сверхширокая 0.5×', lens({ distortion: 32, fringe: 18, vignette: 32, softness: 30, glow: 6, grain: 8, warmth: 4, saturation: 110, contrast: 106, sharpen: 40 })],
  'iphone-tele': ['iPhone, телевик 5×', lens({ distortion: -8, fringe: 3, vignette: 10, softness: 4, grain: 10, warmth: 4, saturation: 108, contrast: 105, sharpen: 35 })],
  'iphone-front': ['iPhone, фронтальная', lens({ distortion: 12, fringe: 10, vignette: 18, softness: 18, glow: 14, resolution: 75, grain: 10, warmth: 12, saturation: 106, sharpen: 25 })],
  gopro: ['Экшн-камера', lens({ distortion: 65, fringe: 25, vignette: 25, softness: 20, grain: 6, saturation: 126, contrast: 112, sharpen: 60 })],
  fisheye: ['Фишай', lens({ distortion: 100, fringe: 40, vignette: 75, softness: 45, saturation: 106, contrast: 105, sharpen: 20 })],
  anamorphic: ['Кино, анаморфот', lens({ distortion: 8, fringe: 22, vignette: 38, softness: 25, glow: 18, flare: 65, grain: 12, warmth: -8, saturation: 92, contrast: 108, sharpen: 10, bars: true })],
  vintage: ['Старый объектив 50 мм', lens({ distortion: 4, fringe: 30, vignette: 48, softness: 60, glow: 45, warmGlow: true, grain: 20, warmth: 24, saturation: 88, contrast: 92 })],
  disposable: ['Одноразовая плёночная', lens({ distortion: 14, fringe: 35, vignette: 62, softness: 40, glow: 22, warmGlow: true, resolution: 70, grain: 45, warmth: 30, saturation: 118, contrast: 112 })],
  camcorder: ['Камкордер 90-х', lens({ distortion: 12, fringe: 55, vignette: 20, softness: 25, glow: 28, resolution: 36, grain: 28, warmth: -5, saturation: 122, contrast: 94, sharpen: 75 })],
  cctv: ['Камера наблюдения', lens({ distortion: 55, fringe: 8, vignette: 42, softness: 15, resolution: 34, grain: 38, saturation: 0, contrast: 116, sharpen: 80 })],
} as const satisfies Record<string, readonly [string, LensProfile]>;
export type Preset = keyof typeof PRESETS;
export const PRESET_OPTIONS = (Object.keys(PRESETS) as Preset[]).map((value) => ({ value, label: PRESETS[value][0] }));

/** A share of every effect: 0 leaves the picture alone, 100 is the lens as it is. */
export function scaled(profile: LensProfile, percent: number): LensProfile {
  const share = percent / 100;
  const towards = (neutral: number, value: number) => neutral + (value - neutral) * share;
  return {
    ...profile,
    distortion: towards(0, profile.distortion),
    fringe: towards(0, profile.fringe),
    vignette: towards(0, profile.vignette),
    softness: towards(0, profile.softness),
    glow: towards(0, profile.glow),
    flare: towards(0, profile.flare),
    resolution: towards(100, profile.resolution),
    grain: towards(0, profile.grain),
    warmth: towards(0, profile.warmth),
    saturation: towards(100, profile.saturation),
    contrast: towards(100, profile.contrast),
    sharpen: towards(0, profile.sharpen),
    bars: profile.bars && share > 0,
  };
}
