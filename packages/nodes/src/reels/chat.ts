import { defineNode, NodeError, Param, Port } from '@remppeg/node-sdk';

const MAX_MESSAGES = 40;
const MAX_CHARS = 300;
const FPS = 30;

export interface Line {
  mine: boolean;
  text: string;
}
export interface Sent extends Line {
  at: number;
  /** When the dots start, for a message that comes from the other side. */
  typing: number | null;
}

/** A line is a message. One that starts with `>` or `я:` is the sender's own. */
export function parseChat(script: string): Line[] {
  return script.split('\n').flatMap((raw) => {
    const mine = /^\s*(>|я\s*:|me\s*:)/i.exec(raw);
    const text = raw.slice(mine?.[0].length ?? 0).trim();
    return text ? [{ mine: !!mine, text }] : [];
  });
}

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));
const round = (value: number) => Number(value.toFixed(3));

/** When every message appears: longer ones take longer to type. */
export function schedule(lines: readonly Line[], speed: number, hold: number): { messages: Sent[]; duration: number } {
  let clock = 0;
  const messages = lines.map((line, i) => {
    // The first message is there almost at once: a still screen is swiped away.
    const pause = i === 0 ? 0.2 : (line.mine ? clamp(0.5 + line.text.length * 0.025, 0.7, 2) : 0.35) / speed;
    clock += pause;
    const typing = !line.mine && i > 0 ? clock : null;
    if (typing !== null) clock += clamp(0.35 + line.text.length * 0.03, 0.5, 2) / speed;
    return { ...line, at: round(clock), typing: typing === null ? null : round(typing) };
  });
  return { messages, duration: round(clock + hold) };
}

/** A short rising blip: one pitch for what comes in, another for what goes out. */
const blip = (from: number) => `aevalsrc='0.5*sin(2*PI*(${from}+2200*t)*t)*exp(-28*t)':s=48000:d=0.16`;

export function soundChains(messages: readonly Sent[], duration: number, sounds: boolean, musicGain: number | null): string[] {
  const chains = [`anullsrc=r=48000:cl=stereo,atrim=duration=${duration}[base]`];
  const mixed = ['[base]'];
  if (sounds) {
    for (const [input, mine] of [[1, false], [2, true]] as const) {
      const own = messages.flatMap((message, i) => (message.mine === mine ? [{ ...message, i }] : []));
      if (own.length === 0) continue;
      chains.push(`[${input}:a]aformat=sample_fmts=fltp:channel_layouts=stereo,asplit=${own.length}${own.map(({ i }) => `[c${i}]`).join('')}`);
      for (const { at, i } of own) {
        chains.push(`[c${i}]adelay=${Math.round(at * 1000)}:all=1[s${i}]`);
        mixed.push(`[s${i}]`);
      }
    }
  }
  if (musicGain !== null) {
    const fade = Math.min(1.5, duration / 4);
    chains.push(
      `[3:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,atrim=duration=${duration},volume=${musicGain}dB,`
        + `afade=t=out:st=${(duration - fade).toFixed(3)}:d=${fade.toFixed(3)}[music]`,
    );
    mixed.push('[music]');
  }
  chains.push(`${mixed.join('')}amix=inputs=${mixed.length}:duration=first:normalize=0,alimiter=limit=0.97:level=false:latency=true[a]`);
  return chains;
}

export const ChatStoryNode = defineNode({
  id: 'reels.chat',
  meta: {
    title: 'Chat Story',
    category: 'reels',
    icon: 'material-symbols:forum-outline-rounded',
    description: 'Переписка, которая печатается сама: вертикальное видео с набором сообщений и звуками',
  },
  inputs: {
    avatar: Port.image({ label: 'Avatar (optional)', optional: true }),
    music: Port.audio({ label: 'Music (optional)', optional: true }),
  },
  outputs: { video: Port.video({ label: 'Result' }) },
  params: {
    script: Param.text({
      label: 'Messages', multiline: true, maxLength: 6000, connectable: true,
      default: 'Привет! Ты видел это? 👀\n> Что именно?\nРедактор, который сам монтирует\n> Да ладно',
      description: 'Строка — сообщение. Свои начинайте с «>» или «я:»',
    }),
    name: Param.text({ label: 'Name', default: 'Саша', maxLength: 40 }),
    theme: Param.select({
      label: 'Theme',
      default: 'dark',
      options: [{ value: 'dark', label: 'Тёмная' }, { value: 'light', label: 'Светлая' }],
    }),
    accent: Param.color({ label: 'Color of own messages', default: '#7C5CFF' }),
    speed: Param.number({ label: 'Speed', default: 1, min: 0.5, max: 2.5, step: 0.1, unit: '×' }),
    hold: Param.number({ label: 'Hold at the end', default: 1.5, min: 0, max: 10, step: 0.5, unit: 's' }),
    size: Param.select({
      label: 'Size',
      default: '1080x1920',
      options: [{ value: '1080x1920', label: '1080 × 1920' }, { value: '720x1280', label: '720 × 1280' }],
    }),
    sounds: Param.boolean({ label: 'Message sounds', default: true }),
    musicGain: Param.number({ label: 'Music gain', default: -16, min: -40, max: 6, step: 0.5, unit: 'dB' }),
  },
  validate({ script }) {
    const lines = parseChat(script);
    if (lines.length === 0) return 'Напишите хотя бы одно сообщение';
    if (lines.length > MAX_MESSAGES) return `Сообщений не больше ${MAX_MESSAGES}`;
    return lines.some((line) => line.text.length > MAX_CHARS) ? `Сообщение не длиннее ${MAX_CHARS} знаков` : null;
  },
  async processing({ inputs, params, ctx }) {
    const lines = parseChat(params.script);
    // Text that came over a link has not been through `validate`.
    if (lines.length === 0 || lines.length > MAX_MESSAGES) throw new NodeError(`Нужно от 1 до ${MAX_MESSAGES} сообщений`);
    const { messages, duration } = schedule(lines.map((l) => ({ ...l, text: l.text.slice(0, MAX_CHARS) })), params.speed, params.hold);
    const [width, height] = params.size.split('x').map(Number);
    const drawn = await ctx.ml({
      task: 'chat',
      inputs: inputs.avatar ? { avatar: inputs.avatar } : {},
      options: { width, height, fps: FPS, duration, messages, name: params.name, theme: params.theme, accent: params.accent },
    });
    const outPath = ctx.tempFile('.mp4');
    const command = ctx.ffmpeg().input(drawn.video!).generate(blip(520)).generate(blip(760));
    if (inputs.music) command.input(inputs.music.path, '-stream_loop', '-1');
    await command
      .complexFilter(...soundChains(messages, duration, params.sounds, inputs.music ? params.musicGain : null))
      .map('0:v:0', '[a]')
      .expectDuration(duration)
      .output(outPath, { video: 'copy', audio: 'aac' })
      .run({ progress: [80, 100] });
    return { video: outPath };
  },
});
