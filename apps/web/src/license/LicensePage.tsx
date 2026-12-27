import type { LicenseDTO } from '@remppeg/protocol';
import { useEffect, useState, type FormEvent } from 'react';
import { api } from '../lib/api.ts';
import { plural } from '../lib/format.ts';
import { navigate } from '../lib/router.ts';
import { notify, reportError } from '../store/ui.ts';
import { Button, EmptyState, Icon, IconButton } from '../ui/controls.tsx';
import { ConfirmDialog } from '../ui/overlays.tsx';

const FIELD =
  'h-10 min-w-0 rounded-xl bg-surface-container-highest px-3 outline-none placeholder:text-outline focus:ring-2 focus:ring-primary';

export function LicensePage() {
  const [license, setLicense] = useState<LicenseDTO | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [leaving, setLeaving] = useState(false);

  useEffect(() => {
    api.license().then(setLicense, (error: Error) => setFailure(error.message));
  }, []);

  const activate = (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    api
      .activate(password)
      .then((now) => {
        setPassword('');
        setLicense(now);
        notify('Библиотека подключена');
      }, reportError)
      .finally(() => setBusy(false));
  };
  const count = license
    ? [
        license.sounds && plural(license.sounds, 'звук', 'звука', 'звуков'),
        license.transitions && plural(license.transitions, 'переход', 'перехода', 'переходов'),
      ].filter(Boolean).join(' · ')
    : '';

  return (
    <main className="mx-auto h-full max-w-4xl overflow-y-auto px-6 py-10">
      <title>Лицензия — remppeg</title>
      <header className="flex items-center gap-3 pb-3">
        <IconButton icon="material-symbols:arrow-back-rounded" label="К проектам" onClick={() => navigate('/')} />
        <h1 className="grow text-headline">Лицензия</h1>
      </header>
      <p className="max-w-2xl pb-8 text-on-surface-variant">
        Звуки и клипы переходов лежат в редакторе зашифрованными. Пароль открывает их для нод Sound Library,
        Transition и FX Transition на этом сервере. Сам пароль нигде не сохраняется.
      </p>
      {failure && <EmptyState icon="material-symbols:cloud-off-outline-rounded" title="Не удалось узнать статус" text={failure} />}
      {license && !license.present && (
        <EmptyState icon="material-symbols:inventory-2-outline-rounded" title="Архива нет" text="В этой сборке нет файлов библиотеки." />
      )}
      {license?.present && (
        <section className="rounded-3xl bg-surface-container-low p-4">
          <div className="flex items-center gap-3 px-2 pb-1">
            <Icon name={license.activated ? 'material-symbols:verified-rounded' : 'material-symbols:lock-outline'} size={28} />
            <h2 className="grow text-title">{license.activated ? 'Активировано' : 'Не активировано'}</h2>
            <span className="text-small text-on-surface-variant">{count}</span>
          </div>
          {license.activated ? (
            <div className="flex justify-end pt-2">
              <Button variant="text" onClick={() => setLeaving(true)}>Отключить</Button>
            </div>
          ) : (
            <form onSubmit={activate} className="flex flex-wrap items-center gap-2 pt-2">
              <input
                type="password"
                aria-label="Пароль библиотеки"
                placeholder="Пароль библиотеки"
                autoComplete="current-password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                className={`${FIELD} grow`}
              />
              <Button type="submit" disabled={busy || password === ''}>{busy ? 'Проверяю…' : 'Активировать'}</Button>
            </form>
          )}
        </section>
      )}
      {leaving && (
        <ConfirmDialog
          title="Отключить библиотеку?"
          text="Новые рендеры со звуками из неё не получатся, пока пароль не введут снова."
          action="Отключить"
          onConfirm={() => {
            setLeaving(false);
            api.deactivate().then(setLicense, reportError);
          }}
          onClose={() => setLeaving(false)}
        />
      )}
    </main>
  );
}
