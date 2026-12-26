import { defineNode, Param, Port } from '@remppeg/node-sdk';

/** Frame sizes the networks ask for. Every side is even, as video codecs want. */
export const SOCIAL_FORMATS = {
  'instagram-reels': ['Instagram Reels и Stories', 1080, 1920, '9:16'],
  'instagram-portrait': ['Instagram пост 4:5', 1080, 1350, '4:5'],
  'instagram-square': ['Instagram пост квадрат', 1080, 1080, '1:1'],
  'instagram-landscape': ['Instagram пост горизонтальный', 1080, 566, '1.91:1'],
  tiktok: ['TikTok', 1080, 1920, '9:16'],
  'youtube-shorts': ['YouTube Shorts', 1080, 1920, '9:16'],
  'youtube-video': ['YouTube видео', 1920, 1080, '16:9'],
  'youtube-4k': ['YouTube 4K', 3840, 2160, '16:9'],
  'youtube-thumbnail': ['YouTube обложка видео', 1280, 720, '16:9'],
  'youtube-banner': ['YouTube шапка канала', 2560, 1440, '16:9'],
  'telegram-stories': ['Telegram Stories', 1080, 1920, '9:16'],
  'vk-clips': ['VK Клипы', 1080, 1920, '9:16'],
  'vk-post': ['VK пост', 1080, 1080, '1:1'],
  'x-landscape': ['X (Twitter) горизонтальный', 1600, 900, '16:9'],
  'x-square': ['X (Twitter) квадрат', 1080, 1080, '1:1'],
  'facebook-feed': ['Facebook лента', 1080, 1350, '4:5'],
  linkedin: ['LinkedIn', 1200, 628, '1.91:1'],
  pinterest: ['Pinterest', 1000, 1500, '2:3'],
  twitch: ['Twitch', 1920, 1080, '16:9'],
} as const;
type Format = keyof typeof SOCIAL_FORMATS;

export const SocialSizeNode = defineNode({
  id: 'value.social-size',
  runtime: 'inline',
  meta: {
    title: 'Social Size',
    category: 'value',
    icon: 'material-symbols:aspect-ratio-outline-rounded',
    description: 'Размер кадра и соотношение сторон для выбранной соцсети',
  },
  inputs: {},
  outputs: {
    width: Port.number({ label: 'Width' }),
    height: Port.number({ label: 'Height' }),
    ratio: Port.string({ label: 'Aspect (9:16)' }),
    aspect: Port.number({ label: 'Width ÷ Height' }),
  },
  params: {
    format: Param.select({
      label: 'Format',
      default: 'instagram-reels',
      options: (Object.keys(SOCIAL_FORMATS) as Format[]).map((value) => {
        const [name, width, height] = SOCIAL_FORMATS[value];
        return { value, label: `${name} · ${width}×${height}` };
      }),
    }),
  },
  processing({ params }) {
    const [, width, height, ratio] = SOCIAL_FORMATS[params.format];
    return { width, height, ratio, aspect: Number((width / height).toFixed(4)) };
  },
});
