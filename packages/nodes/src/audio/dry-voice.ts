/** Makes a studio-clean voice, a synthetic one above all, sound like a person in a room. */
import { reverb, SPACES } from './space.ts';

export type Room = 'booth' | 'room' | 'hall';

export interface DryVoice {
  room: Room;
  /** 0–100, 30 is the echo the place has by itself. */
  echo: number;
  noise: number;
  warmth: number;
  alive: number;
}

const n = (value: number) => value.toFixed(4);
const STEREO = 'aformat=sample_fmts=fltp:channel_layouts=stereo';

/** From `[0:a]` to `[a]`. */
export function dryVoiceGraph({ room, echo, noise, warmth, alive }: DryVoice, duration: number): string[] {
  const warm = warmth / 100;
  const voice = ['aresample=48000', 'aformat=sample_fmts=fltp:channel_layouts=mono', 'highpass=f=70'];
  if (warm > 0) {
    // A microphone at arm's length: fuller below, softer on the hissing and on the very top.
    voice.push(
      `bass=g=${n(4 * warm)}:f=180`, `equalizer=f=3800:t=q:w=1.2:g=${n(-3.5 * warm)}`, `treble=g=${n(-4 * warm)}:f=9000`,
      // The make-up gain keeps the voice as loud as it came. (Oversampling would cost asoftclip 6 dB.)
      'acompressor=threshold=-18dB:ratio=2:attack=15:release=220:makeup=1.5', 'asoftclip=type=tanh',
    );
  }
  // Nobody holds their head still: the level drifts by less than a decibel.
  if (alive > 0) voice.push(`volume='1+${n((0.09 * alive) / 100)}*(sin(2*PI*t*0.31)+sin(2*PI*t*0.113+1.3))/2':eval=frame`);
  voice.push('pan=stereo|c0=c0|c1=c0', STEREO);

  const place = SPACES[room];
  const chains: string[] = [];
  const mixed = ['[dry]'];
  if (echo > 0) {
    chains.push(`[0:a]${voice.join(',')},asplit=2[dry][send]`, ...reverb(place, 'send', 'wet', place.wet + 20 * Math.log10(echo / 30)));
    mixed.push('[wet]');
  } else chains.push(`[0:a]${voice.join(',')}[dry]`);

  if (noise > 0) {
    // The quiet of a real room, which also fills the dead silence between phrases.
    const level = n(10 ** ((-62 + (30 * noise) / 100) / 20));
    const hiss = (seed: number) => `anoisesrc=r=48000:d=${n(duration)}:c=pink:a=${level}:seed=${seed},aformat=sample_fmts=fltp:channel_layouts=mono`;
    chains.push(`${hiss(5)}[left]`, `${hiss(17)}[right]`, `[left][right]amerge=inputs=2,highpass=f=90,lowpass=f=6000,${STEREO}[air]`);
    mixed.push('[air]');
  }
  const limit = 'alimiter=limit=0.97:level=false:latency=true';
  chains.push(mixed.length > 1 ? `${mixed.join('')}amix=inputs=${mixed.length}:duration=first:normalize=0,${limit}[a]` : `[dry]${limit}[a]`);
  return chains;
}
