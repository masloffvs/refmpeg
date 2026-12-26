import { useEffect, useState } from 'react';
import { api } from '../lib/api.ts';
import { nextNotice, type UpdateNotice } from '../lib/update.ts';
import { Button, cx, Icon } from './controls.tsx';

const NOTICES = {
  building: {
    icon: 'material-symbols:system-update-alt-rounded',
    colors: 'bg-tertiary-container text-on-tertiary-container',
    title: 'Началось обновление сервера',
    text: 'Лучше пока сделать паузу: скоро он перезапустится, и свежие изменения могут потеряться.',
  },
  restarting: {
    icon: 'material-symbols:restart-alt-rounded',
    colors: 'bg-error-container text-on-error-container',
    title: 'Сервер перезапускается',
    text: 'Не закрывайте и не перезагружайте страницу: изменения сейчас не сохраняются.',
  },
  done: {
    icon: 'material-symbols:check-circle-rounded',
    colors: 'bg-secondary-container text-on-secondary-container',
    title: 'Обновление закончилось',
    text: 'Перезагрузите страницу, чтобы получить новую версию.',
  },
} as const;

/** Warns that the server is being updated. It asks on every page, as any of them may be open. */
export function UpdateBanner() {
  const [notice, setNotice] = useState<UpdateNotice>(null);
  useEffect(() => {
    let shown: UpdateNotice = null;
    let timer = 0;
    let alive = true;
    const poll = async () => {
      shown = nextNotice(shown, await api.update().catch(() => 'unreachable' as const));
      if (!alive) return;
      setNotice(shown);
      timer = window.setTimeout(poll, shown === 'building' || shown === 'restarting' ? 3000 : 10_000);
    };
    void poll();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, []);

  if (!notice) return null;
  const { icon, colors, title, text } = NOTICES[notice];
  return (
    <div className="pointer-events-none fixed inset-x-4 top-20 z-40 flex justify-center">
      <div
        role="alert"
        className={cx('pointer-events-auto flex max-w-2xl animate-enter items-center gap-4 rounded-2xl px-5 py-3 shadow-xl shadow-scrim/40', colors)}
      >
        <Icon name={icon} size={28} />
        <div>
          <p className="text-label">{title}</p>
          <p className="text-sm">{text}</p>
        </div>
        {notice === 'done' && <Button onClick={() => location.reload()}>Перезагрузить</Button>}
      </div>
    </div>
  );
}
