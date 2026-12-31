import type { PortKind } from '@remppeg/node-sdk';

export const KIND: Record<PortKind, { color: string; icon: string; label: string }> = {
  video: { color: 'var(--color-port-video)', icon: 'material-symbols:movie-outline-rounded', label: 'Видео' },
  audio: { color: 'var(--color-port-audio)', icon: 'material-symbols:music-note-outline-rounded', label: 'Аудио' },
  image: { color: 'var(--color-port-image)', icon: 'material-symbols:image-outline-rounded', label: 'Картинка' },
  number: { color: 'var(--color-port-number)', icon: 'material-symbols:numbers-rounded', label: 'Число' },
  string: { color: 'var(--color-port-string)', icon: 'material-symbols:text-fields-rounded', label: 'Текст' },
  character: { color: 'var(--color-port-character)', icon: 'material-symbols:person-outline-rounded', label: 'Персонаж' },
};
