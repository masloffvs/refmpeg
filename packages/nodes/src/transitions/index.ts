import { defineNode, NodeError, Param, Port } from '@remppeg/node-sdk';
import { soundChains, soundParams, transitionSound } from '../editing/transition-sound.ts';
import { audioChain, fitFilter } from '../filters.ts';
import { BOUNCE_SECONDS, bounceChains, DIRECTIONS, type Direction } from './bounce.ts';
import { CLIPS } from './library.ts';

export * from './library.ts';

/** A light leak does not hide a cut by itself: the clips melt into each other under it. */
const LEAK_MELT = 0.25;

export const FxTransitionNode = defineNode({
  id: 'video.fx-transition',
  meta: {
    title: 'FX Transition',
    category: 'editing',
    icon: 'material-symbols:local-fire-department-rounded',
    description: 'Переход с эффектом: плёночный прожог, засвет или RGB-прыжок. Клипы идут встык, длина не сокращается',
  },
  inputs: {
    a: Port.video({ label: 'From' }),
    b: Port.video({ label: 'To' }),
    sound: Port.audio({ label: 'Own sound', optional: true }),
  },
  outputs: { video: Port.video({ label: 'Result' }) },
  params: {
    style: Param.select({
      label: 'Effect',
      default: 'bounce-left',
      description: 'Прожоги и засветы открываются паролем на странице «Лицензия»',
      options: [
        ...Object.entries(DIRECTIONS).map(([id, { label }]) => ({ value: `bounce-${id}`, label: `RGB-прыжок · ${label}` })),
        ...CLIPS.map((clip) => ({ value: clip.id, label: clip.label })),
      ],
    }),
    speed: Param.number({ label: 'Speed', default: 100, min: 25, max: 200, step: 5, integer: true, unit: '%' }),
    strength: Param.number({ label: 'Strength', default: 100, min: 10, max: 100, step: 5, integer: true, unit: '%' }),
    ...soundParams,
  },
  async processing({ inputs, params, ctx }) {
    const lengthA = inputs.a.info.duration ?? 0;
    const lengthB = inputs.b.info.duration ?? 0;
    const speed = params.speed / 100;
    const strength = params.strength / 100;
    const clip = CLIPS.find((candidate) => candidate.id === params.style);
    const direction = params.style.replace(/^bounce-/, '') as Direction;
    if (!clip && !(direction in DIRECTIONS)) throw new NodeError('Такого перехода нет');
    // What the effect needs on each side of the cut.
    const before = clip ? clip.hit / speed : BOUNCE_SECONDS / speed / 2;
    const after = clip ? (clip.duration - clip.hit) / speed : before;
    if (lengthA < before || lengthB < Math.min(after, before)) throw new NodeError('Клип короче перехода');

    const { fps } = inputs.a.info;
    const width = inputs.a.info.width ?? 1920;
    const height = inputs.a.info.height ?? 1080;
    const rate = fps ?? 30;
    const prepare = `${fitFilter(width, height, 'contain')},fps=${rate},settb=AVTB,format=yuv420p`;
    const effect = await transitionSound(ctx, inputs.sound, params);
    const command = ctx.ffmpeg().input(inputs.a.path).input(inputs.b.path);
    const chains = [`[0:v]${prepare}[va]`, `[1:v]${prepare}[vb]`];

    const melt = clip?.group === 'leak' ? LEAK_MELT / speed : 0;
    if (melt) {
      // Each side holds its last frame for half of the melt, so that the length stays the sum.
      chains.push(
        `[va]tpad=stop_mode=clone:stop_duration=${(melt / 2).toFixed(3)}[ha]`,
        `[vb]tpad=start_mode=clone:start_duration=${(melt / 2).toFixed(3)}[hb]`,
        `[ha][hb]xfade=transition=fade:duration=${melt.toFixed(3)}:offset=${(lengthA - melt / 2).toFixed(3)},format=gbrp[cut]`,
      );
    } else {
      chains.push('[va][vb]concat=n=2:v=1:a=0,format=gbrp[cut]');
    }

    if (clip) {
      command.input(await ctx.libraryClip(clip.id));
      // Black changes nothing under the screen blend: the light waits in black until its turn.
      chains.push(
        `[2:v]setpts=(PTS-STARTPTS)/${speed},${fitFilter(width, height, 'cover')},fps=${rate},format=gbrp,`
          + `tpad=start_duration=${(lengthA - before).toFixed(3)}:color=black[light]`,
        `[cut][light]blend=all_mode=screen:all_opacity=${strength}:eof_action=pass:repeatlast=0,format=yuv420p[v]`,
      );
    } else {
      const from = Math.round((lengthA - before) * rate);
      chains.push(
        ...bounceChains({ direction, width, height, from, frames: Math.round(before * 2 * rate), strength }),
        '[bounced]format=yuv420p[v]',
      );
    }

    chains.push(
      audioChain(inputs.a, 0, 'aa'),
      audioChain(inputs.b, 1, 'ab'),
      `[aa][ab]concat=n=2:v=0:a=1[${effect ? 'cross' : 'a'}]`,
    );
    if (effect) {
      const input = clip ? 3 : 2;
      command.input(effect.path);
      chains.push(...soundChains(effect, input, lengthA + params.sfxOffset / 1000, 'cross'));
    }
    const outPath = ctx.tempFile('.mp4');
    await command
      .complexFilter(...chains)
      .map('[v]', '[a]')
      .expectDuration(lengthA + lengthB)
      .output(outPath)
      // Listening to an own sound has already taken the first part of the bar.
      .run({ progress: [inputs.sound ? 15 : 0, 100] });
    return { video: outPath };
  },
});
