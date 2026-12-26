import { createRegistry } from '@remppeg/node-sdk';
import * as adapter from './adapter/index.ts';
export * from './ai/index.ts';
export * from './remotion/index.ts';
import { FishSpeechNode, FishTranscribeNode } from './ai/fish-audio.ts';
import { NanoBananaNode } from './ai/nano-banana.ts';
import { TranslateNode } from './ai/translate.ts';
import * as audio from './audio/index.ts';
import * as color from './color/index.ts';
import * as composite from './composite/index.ts';
import * as keying from './composite/keying.ts';
import { ConcatNode } from './editing/concat.ts';
import { CrossfadeNode } from './editing/crossfade.ts';
import { FadeNode } from './editing/fade.ts';
import { SpeedNode } from './editing/speed.ts';
import { TrimNode } from './editing/trim.ts';
import * as output from './output/index.ts';
import * as source from './source/index.ts';
import * as transform from './transform/index.ts';
import * as value from './value/index.ts';

/** The single list of built-in nodes. Adding a node here is all the UI and workers need. */
export const registry = createRegistry([
  source.VideoSourceNode,
  source.AudioSourceNode,
  source.ImageSourceNode,
  TrimNode,
  ConcatNode,
  CrossfadeNode,
  SpeedNode,
  FadeNode,
  transform.ResizeNode,
  transform.CropNode,
  transform.RotateNode,
  color.ColorNode,
  color.BlurNode,
  composite.OverlayNode,
  composite.TextNode,
  keying.ChromaKeyNode,
  keying.ChromaMatteNode,
  keying.LumaMatteNode,
  keying.MaskCompositeNode,
  NanoBananaNode,
  FishSpeechNode,
  FishTranscribeNode,
  TranslateNode,
  audio.AttachAudioNode,
  audio.AudioSequenceNode,
  audio.MixNode,
  audio.VolumeNode,
  audio.LoudnessNode,
  adapter.ExtractAudioNode,
  adapter.ExtractFrameNode,
  adapter.ImageToVideoNode,
  adapter.WaveformNode,
  adapter.NumberToTextNode,
  value.NumberNode,
  value.TextValueNode,
  value.MathNode,
  value.MediaInfoNode,
  output.ExportNode,
  output.GifNode,
]);
