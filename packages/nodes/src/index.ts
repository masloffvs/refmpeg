import { createRegistry } from '@remppeg/node-sdk';
import * as adapter from './adapter/index.ts';
export * from './ai/index.ts';
export * from './reels/ass.ts';
export * from './remotion/index.ts';
import { GeminiSpeechNode } from './ai/gemini-speech.ts';
import { FishSpeechNode, FishTranscribeNode } from './ai/fish-audio.ts';
import { NanoBananaNode } from './ai/nano-banana.ts';
import { TranslateNode } from './ai/translate.ts';
import * as audio from './audio/index.ts';
import { VoiceMusicNode } from './audio/voice-music.ts';
import * as color from './color/index.ts';
import * as composite from './composite/index.ts';
import * as keying from './composite/keying.ts';
import { ConcatNode } from './editing/concat.ts';
import { CrossfadeNode } from './editing/crossfade.ts';
import { FadeNode } from './editing/fade.ts';
import { SpeedNode } from './editing/speed.ts';
import { TrimNode } from './editing/trim.ts';
import * as output from './output/index.ts';
import * as reels from './reels/index.ts';
import * as source from './source/index.ts';
import * as transform from './transform/index.ts';
import * as value from './value/index.ts';
import * as vision from './vision/index.ts';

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
  GeminiSpeechNode,
  reels.LocalTranscribeNode,
  vision.RemoveBackgroundNode,
  vision.RemoveImageBackgroundNode,
  vision.TrackNode,
  vision.ReframeNode,
  reels.ReelsSplitNode,
  reels.TalkingHeadNode,
  reels.CaptionsNode,
  reels.ReelsFillNode,
  reels.PunchZoomNode,
  reels.ProgressBarNode,
  audio.AttachAudioNode,
  audio.AudioSequenceNode,
  audio.MixNode,
  VoiceMusicNode,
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
