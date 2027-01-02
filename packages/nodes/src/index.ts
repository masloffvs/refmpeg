import { createRegistry } from '@remppeg/node-sdk';
import * as adapter from './adapter/index.ts';
export * from './ai/index.ts';
export { photoPrompts, type PhotoPrompt } from './character/prompts.ts';
export { standInFor } from './draft/index.ts';
export { EQ_FREQUENCIES, equalizerResponse } from './audio/equalizer.ts';
export * from './optics/graph.ts';
export * from './optics/profile.ts';
export * from './reels/ass.ts';
export { fillTemplate, trimText } from './text/index.ts';
export { describeCountry } from './value/country.ts';
export { SOCIAL_FORMATS } from './value/social.ts';
export * from './remotion/index.ts';
export * from './project/index.ts';
export * from './sfx/library.ts';
export { formatGraph } from './reels/format-graph.ts';
export { recipeSchema } from './reels/format.ts';
export * from './transitions/library.ts';
import { GeminiSpeechNode } from './ai/gemini-speech.ts';
import { FishSpeechNode, FishTranscribeNode } from './ai/fish-audio.ts';
import { NanoBananaNode } from './ai/nano-banana.ts';
import { TranslateNode } from './ai/translate.ts';
import * as effects from './audio/effects.ts';
import { EqualizerNode } from './audio/equalizer.ts';
import { CompressorNode } from './audio/dynamics.ts';
import { DenoiseNode } from './audio/denoise.ts';
import { AudioTrimNode } from './audio/trim.ts';
import { FxTransitionNode } from './transitions/index.ts';
import { BeatCutNode } from './editing/beat-cut.ts';
import { JumpCutNode } from './editing/jump-cut.ts';
import { MontageNode } from './editing/montage.ts';
import { FaceZoomNode, SmartZoomNode } from './reels/zoom-nodes.ts';
import { ChatStoryNode } from './reels/chat.ts';
import { FormatNode } from './reels/format.ts';
import { RetentionNode } from './reels/retention.ts';
import { SoundDesignNode } from './sfx/design.ts';
import { BannerNode } from './composite/banner.ts';
import { BeatZoomNode } from './composite/beat-zoom.ts';
import { ClickNode, PencilNode } from './composite/mark.ts';
import { PointZoomNode } from './editing/point-zoom.ts';
import * as spatial from './audio/spatial.ts';
import * as sfx from './sfx/index.ts';
import * as audio from './audio/index.ts';
import { VoiceMusicNode } from './audio/voice-music.ts';
import { CharacterNode, CharacterSceneNode } from './character/index.ts';
import * as color from './color/index.ts';
import { ColorSourceNode } from './source/color.ts';
import * as composite from './composite/index.ts';
import * as keying from './composite/keying.ts';
import * as logic from './logic/index.ts';
import * as optics from './optics/index.ts';
import { InputRequestNode, OutputResponseNode } from './project/nodes.ts';
import { ConcatNode } from './editing/concat.ts';
import { CrossfadeNode } from './editing/crossfade.ts';
import { FadeNode } from './editing/fade.ts';
import { SpeedNode } from './editing/speed.ts';
import { TrimNode } from './editing/trim.ts';
import * as output from './output/index.ts';
import * as compress from './output/compress.ts';
import * as split from './split/index.ts';
import * as topics from './ai/topic-splitter.ts';
import * as reels from './reels/index.ts';
import * as source from './source/index.ts';
import * as text from './text/index.ts';
import { HandheldNode } from './transform/handheld.ts';
import * as transform from './transform/index.ts';
import { CountryNode } from './value/country.ts';
import * as value from './value/index.ts';
import { SocialSizeNode } from './value/social.ts';
import * as vision from './vision/index.ts';

/** The single list of built-in nodes. Adding a node here is all the UI and workers need. */
export const registry = createRegistry([
  InputRequestNode,
  OutputResponseNode,
  source.VideoSourceNode,
  source.AudioSourceNode,
  source.ImageSourceNode,
  ColorSourceNode,
  TrimNode,
  ConcatNode,
  CrossfadeNode,
  FxTransitionNode,
  JumpCutNode,
  MontageNode,
  BeatCutNode,
  FaceZoomNode,
  SmartZoomNode,
  ChatStoryNode,
  FormatNode,
  RetentionNode,
  SoundDesignNode,
  BannerNode,
  BeatZoomNode,
  PointZoomNode,
  PencilNode,
  ClickNode,
  sfx.SoundLibraryNode,
  spatial.DryVoiceNode,
  spatial.StereoPositionNode,
  SpeedNode,
  FadeNode,
  transform.ResizeNode,
  transform.CropNode,
  transform.RotateNode,
  optics.CameraOpticsNode,
  optics.LensNode,
  HandheldNode,
  color.ColorNode,
  color.BlurNode,
  composite.OverlayNode,
  composite.TextNode,
  keying.ChromaKeyNode,
  keying.ChromaMatteNode,
  keying.LumaMatteNode,
  keying.MaskCompositeNode,
  NanoBananaNode,
  CharacterNode,
  CharacterSceneNode,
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
  effects.AudioSpeedNode,
  effects.PitchNode,
  effects.RandomStartNode,
  EqualizerNode,
  effects.ToneNode,
  effects.CutNode,
  effects.VoiceEffectNode,
  effects.StereoNode,
  CompressorNode,
  DenoiseNode,
  AudioTrimNode,
  split.SplitSilenceNode,
  split.SplitMeaningNode,
  topics.TopicSplitterNode,
  split.VideoTopicSplitterNode,
  compress.CompressVideoNode,
  compress.CompressImageNode,
  compress.CompressAudioNode,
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
  SocialSizeNode,
  CountryNode,
  text.TrimTextNode,
  text.JoinTextNode,
  text.TemplateNode,
  text.ReplaceTextNode,
  text.SplitTextNode,
  text.ChangeCaseNode,
  text.TextInfoNode,
  text.TextToNumberNode,
  logic.CompareNumbersNode,
  logic.CompareTextNode,
  logic.BooleanNode,
  logic.IfNumberNode,
  logic.IfTextNode,
  output.ExportNode,
  output.GifNode,
]);
