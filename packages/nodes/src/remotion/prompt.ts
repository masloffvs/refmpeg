/** Given to a language model together with a Remotion project, or with an idea for one. */
export const REMOTION_PROMPT = `Ты готовишь проект Remotion для remppeg — нодового видеоредактора. Проект загружают zip-архивом, и он превращается в ноду: входы и настройки ноды берутся из файла remppeg.json, результат рендера идёт на выходы ноды и дальше по графу.

Если у меня уже есть проект — переделай его по этим правилам. Если есть только идея — напиши проект целиком. В ответе дай все файлы с путями.

## Состав архива

- remppeg.json — описание ноды, в корне архива
- package.json — зависимости
- src/index.ts(x) — вызывает registerRoot()
- public/ — картинки, шрифты и другие файлы проекта (по желанию)

Не клади node_modules и .git. Архив — до 200 МБ, распакованный — до 500 МБ.

## remppeg.json

\`\`\`json
{
  "name": "lower-third",
  "title": "Lower Third",
  "description": "Плашка с именем поверх видео",
  "entry": "src/index.tsx",
  "composition": "Main",
  "inputs": {
    "name":   { "type": "string", "label": "Name", "default": "Jane Doe" },
    "quote":  { "type": "string", "multiline": true, "default": "" },
    "size":   { "type": "number", "default": 48, "min": 12, "max": 200, "step": 1 },
    "shadow": { "type": "boolean", "default": true },
    "accent": { "type": "color", "default": "#ff5500" },
    "side":   { "type": "select", "options": ["left", "right"], "default": "left" },
    "clip":   { "type": "video" },
    "logo":   { "type": "image" },
    "music":  { "type": "audio", "required": false }
  },
  "outputs": {
    "overlay": { "type": "video", "transparent": true },
    "poster":  { "type": "image", "transparent": true, "frame": 30 }
  },
  "size": { "from": "clip" }
}
\`\`\`

- name: латиница в нижнем регистре, цифры, дефис. Это идентификатор ноды: повторная загрузка с тем же name обновляет её.
- entry по умолчанию src/index.ts, composition по умолчанию "Main".
- Типы входов: string, number, boolean, color (#RRGGBB), select, video, audio, image. Лишних ключей быть не должно.
- Имена входов и выходов — латиница, цифры, _. Заняты: width, height, fps, duration, remppeg, account, key, ref, children.
- video, audio и image — это порты ноды, к ним подключают другие ноды; "required": true делает вход обязательным. Остальные типы — настройки в инспекторе; string и number можно и подключить проводом.

## Как значения попадают в композицию

Всё приходит в props под теми же именами, что в inputs.

- Медиавход — это СТРОКА-путь или null, если ничего не подключено. Всегда оборачивай в staticFile() и проверяй на null:

\`\`\`tsx
import { OffthreadVideo, Img, Audio, staticFile } from 'remotion';
{clip ? <OffthreadVideo src={staticFile(clip)} /> : null}
{logo ? <Img src={staticFile(logo)} /> : null}
{music ? <Audio src={staticFile(music)} /> : null}
\`\`\`

- Дополнительно приходит props.remppeg. В Remotion Studio его нет, поэтому только через ?.

\`\`\`ts
remppeg?: {
  width: number; height: number; fps: number; durationInFrames: number;
  transparent: boolean;   // этот рендер с прозрачным фоном
  media: Record<string, { width: number | null; height: number | null; fps: number | null; durationInSeconds: number | null }>;
}
\`\`\`

У каждой композиции должны быть defaultProps для всех входов (медиа — null или имя файла из public/ для предпросмотра), чтобы она открывалась без данных.

## Размер кадра, FPS и длительность

- Бери их ТОЛЬКО из useVideoConfig(): const { width, height, fps, durationInFrames } = useVideoConfig().
- Никаких зашитых 1920 и 1080: все размеры, отступы и шрифты считай от width и height, время — от fps и durationInFrames. Кадр может быть вертикальным или квадратным.
- В <Composition> задай разумные width, height, fps, durationInFrames — это значения по умолчанию.
- В ноде есть поля Width, Height, FPS, Duration. Заполненное поле главнее всего. Пустое берётся из входа, названного в size.from (у видео — размер, FPS и длительность, у картинки — размер), а если его нет — из композиции.
- Ширина и высота округляются до чётных.
- Если длительность зависит от данных (например, от длины текста или звука), посчитай её в calculateMetadata из props; учти, что props.remppeg и его поля там могут быть null.

## Что выходит из ноды

Каждый ключ outputs — отдельный выход со своим рендером.

- "type": "video" → mp4 (H.264) со звуком, если он есть в композиции.
- "type": "video", "transparent": true → mov ProRes 4444 с альфа-каналом.
- "type": "image" → png одного кадра ("frame", по умолчанию 0).
- "type": "audio" → wav со звуком композиции.
- "composition" у выхода позволяет брать для него другую композицию.

## Прозрачность

- Прозрачно там, где ничего не нарисовано. Для выхода с "transparent": true не крась фон: ни backgroundColor у корневого AbsoluteFill, ни у body. Если тот же компонент даёт и непрозрачный выход, пиши backgroundColor: remppeg?.transparent ? undefined : '#000'.
- Для видео с альфой внутри композиции используй <OffthreadVideo transparent />.
- Накладывать прозрачный результат на видео в remppeg нужно нодой Overlay (Position: Center, Width: 100%). Остальные ноды и предпросмотр показывают прозрачные места чёрными.
- Обычно прозрачному оверлею НЕ нужно рисовать под собой входное видео: его подложит Overlay.

## Зависимости и ограничения

- Уже стоят (версию не меняй, 4.0.551): remotion, react, react-dom, @remotion/media, @remotion/media-utils, @remotion/google-fonts, @remotion/transitions, @remotion/shapes, @remotion/paths, @remotion/noise, @remotion/motion-blur, @remotion/layout-utils, @remotion/lottie, lottie-web, zod.
- Другие пакеты перечисли в dependencies — они поставятся из npm, но БЕЗ install-скриптов (нативные пакеты не заработают) и только обычными версиями (не git и не file:).
- remotion.config.ts и свои настройки webpack не читаются: Tailwind, алиасы путей и особые загрузчики не работают. CSS-файлы и inline-стили работают.
- Из проекта доступен интернет (шрифты, картинки по ссылке), но не локальная сеть. Ключей и переменных окружения нет.
- Системные шрифты на сервере: Inter, Roboto, DejaVu, Noto (включая CJK и эмодзи).
- Всё должно быть детерминированным: случайные числа только через random() из remotion, анимация только от useCurrentFrame().
- Ресурсы, загружаемые асинхронно, жди через delayRender()/continueRender(); на кадр есть 90 секунд.
`;
