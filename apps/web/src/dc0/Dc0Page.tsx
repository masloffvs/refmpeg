import { dc0Schema, type Dc0BackupDTO, type Dc0DTO } from '@remppeg/protocol';
import { useEffect, useState, type FormEvent } from 'react';
import { api } from '../lib/api.ts';
import { formatAgo, plural } from '../lib/format.ts';
import { navigate } from '../lib/router.ts';
import { notify, reportError } from '../store/ui.ts';
import { Button, cx, EmptyState, Icon, IconButton, LinearProgress, Switch } from '../ui/controls.tsx';
import { ConfirmDialog } from '../ui/overlays.tsx';

const FIELD =
  'h-10 min-w-0 rounded-xl bg-surface-container-highest px-3 outline-none placeholder:text-outline focus:ring-2 focus:ring-primary';
const MASKED = '[-webkit-text-security:disc]';
const POLL = 3000;

/** The file that "Import from JSON" of DC0 reads. */
function downloadSchema() {
  const url = URL.createObjectURL(new Blob([JSON.stringify(dc0Schema, null, 2)], { type: 'application/json' }));
  const link = Object.assign(document.createElement('a'), { href: url, download: 'remppeg.dc0.json' });
  link.click();
  URL.revokeObjectURL(url);
}

export function Dc0Page() {
  const [status, setStatus] = useState<Dc0DTO | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  useEffect(() => {
    const load = () => api.dc0().then((next) => {
      setStatus(next);
      setFailure(null);
    }, (error: Error) => setFailure(error.message));
    void load();
    const timer = setInterval(load, POLL);
    return () => clearInterval(timer);
  }, []);

  return (
    <main className="mx-auto h-full max-w-4xl overflow-y-auto px-6 py-10">
      <title>DC0 — remppeg</title>
      <header className="flex items-center gap-3 pb-3">
        <IconButton icon="material-symbols:arrow-back-rounded" label="К проектам" onClick={() => navigate('/')} />
        <h1 className="grow text-headline">DC0</h1>
      </header>
      <p className="max-w-2xl pb-8 text-on-surface-variant">
        Необязательное хранилище на стороне: туда уходят готовые рендеры и копии проектов, из которых их можно
        восстановить. Пока DC0 не подключён, с сервера ничего не отправляется.
      </p>
      {failure && !status && (
        <EmptyState icon="material-symbols:cloud-off-outline-rounded" title="Не удалось узнать статус" text={failure} />
      )}
      {status && (
        <div className="grid gap-4">
          {!status.connection && <SchemaCard />}
          <Connection key={status.connection?.url ?? ''} status={status} onChange={setStatus} />
          {status.connection && <Sending status={status} onChange={setStatus} />}
          {status.connection && <Backups status={status} onChange={setStatus} />}
          {status.connection && <SchemaCard />}
        </div>
      )}
    </main>
  );
}

function SchemaCard() {
  return (
    <section className="rounded-3xl bg-surface-container-low p-4">
      <h2 className="px-2 pb-1 text-title">Схема для DC0</h2>
      <p className="px-2 pb-3 text-on-surface-variant">
        Скачайте файл и в панели DC0 на странице Projects нажмите Import from JSON. Появятся проект remppeg с
        таблицами и материализатор, а их ключи DC0 покажет один раз: вставьте их сюда.
      </p>
      <Button variant="tonal" icon="material-symbols:download-rounded" onClick={downloadSchema}>Скачать схему</Button>
    </section>
  );
}

function Connection({ status, onChange }: { status: Dc0DTO; onChange(status: Dc0DTO): void }) {
  const { connection } = status;
  const [url, setUrl] = useState(connection?.url ?? '');
  const [projectKey, setProjectKey] = useState('');
  const [materializerKey, setMaterializerKey] = useState('');
  const [renders, setRenders] = useState(true);
  const [backups, setBackups] = useState(true);
  const [busy, setBusy] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const moved = !connection || url.trim().replace(/\/+$/, '') !== connection.url;
  const changed = moved || projectKey.trim() !== '' || materializerKey.trim() !== '';

  const save = (settings: { renders: boolean; backups: boolean }) => {
    setBusy(true);
    return api
      .saveDc0({
        url: url.trim(),
        projectKey: projectKey.trim() || undefined,
        materializerKey: materializerKey.trim() || undefined,
        ...settings,
      })
      .then((next) => {
        setProjectKey('');
        setMaterializerKey('');
        onChange(next);
        notify('Сохранено');
      }, reportError)
      .finally(() => setBusy(false));
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void save(connection ? { renders: connection.renders, backups: connection.backups } : { renders, backups });
  };
  /** A switch saves the connection as it is stored, not what is being typed. */
  const toggle = (next: { renders: boolean; backups: boolean }) => {
    setBusy(true);
    api.saveDc0({ url: connection!.url, ...next }).then(onChange, reportError).finally(() => setBusy(false));
  };
  const options = [
    {
      key: 'renders' as const,
      label: 'Выгружать рендеры',
      hint: 'Итоги каждого запуска: то, что дальше по проекту никуда не подключено. Черновики не уходят.',
      value: connection?.renders ?? renders,
      set: setRenders,
    },
    {
      key: 'backups' as const,
      label: 'Бэкапить проекты',
      hint: 'Граф, загруженные файлы, персонажи и свои ноды. Ключи провайдеров не копируются.',
      value: connection?.backups ?? backups,
      set: setBackups,
    },
  ];

  return (
    <section className="rounded-3xl bg-surface-container-low p-4">
      <h2 className="px-2 pb-3 text-title">{connection ? 'Подключено' : 'Подключение'}</h2>
      <ul>
        {options.map((option) => (
          <li key={option.key} className="flex items-center gap-4 px-2 py-2">
            <div className="min-w-0 grow">
              <div>{option.label}</div>
              <div className="text-small text-on-surface-variant">{option.hint}</div>
            </div>
            <Switch
              label={option.label}
              checked={option.value}
              disabled={busy}
              onChange={(value) => {
                if (!connection) return option.set(value);
                toggle({ renders: connection.renders, backups: connection.backups, [option.key]: value });
              }}
            />
          </li>
        ))}
      </ul>
      <form onSubmit={submit} className="grid gap-2 pt-2">
        <input
          aria-label="Адрес DC0"
          placeholder="Адрес DC0, например http://192.168.1.41:3000"
          autoComplete="off"
          spellCheck={false}
          value={url}
          onChange={(event) => setUrl(event.target.value)}
          className={cx(FIELD, 'font-mono')}
        />
        {/* Not type=password: browsers would offer to save the key as a password of this site. */}
        <input
          aria-label="Ключ проекта"
          placeholder={connection && !moved ? `Ключ проекта •••• ${connection.projectKey}` : 'Ключ проекта (отправка)'}
          autoComplete="off"
          spellCheck={false}
          value={projectKey}
          onChange={(event) => setProjectKey(event.target.value)}
          className={cx(FIELD, MASKED, 'font-mono')}
        />
        <input
          aria-label="Ключ материализатора"
          placeholder={connection?.materializerKey && !moved
            ? `Ключ материализатора •••• ${connection.materializerKey}`
            : 'Ключ материализатора (восстановление)'}
          autoComplete="off"
          spellCheck={false}
          value={materializerKey}
          onChange={(event) => setMaterializerKey(event.target.value)}
          className={cx(FIELD, MASKED, 'font-mono')}
        />
        <div className="flex flex-wrap justify-end gap-2 pt-1">
          {connection && <Button variant="text" onClick={() => setLeaving(true)}>Отключить</Button>}
          <Button type="submit" disabled={busy || !changed || url.trim() === '' || (moved && projectKey.trim() === '')}>
            {busy ? 'Проверяю…' : connection ? 'Сохранить' : 'Подключить'}
          </Button>
        </div>
      </form>
      {leaving && (
        <ConfirmDialog
          title="Отключить DC0?"
          text="Ключи забудутся, отправка остановится. То, что уже в DC0, там и останется."
          action="Отключить"
          onClose={() => setLeaving(false)}
          onConfirm={() => {
            setLeaving(false);
            api.removeDc0().then(onChange, reportError);
          }}
        />
      )}
    </section>
  );
}

function Sending({ status, onChange }: { status: Dc0DTO; onChange(status: Dc0DTO): void }) {
  const { pending, failed, sentRenders, savedProjects, lastSentAt, error } = status;
  return (
    <section className="rounded-3xl bg-surface-container-low p-4">
      <div className="flex flex-wrap items-center gap-3 px-2">
        <h2 className="grow text-title">Отправка</h2>
        <Button
          variant="tonal"
          icon="material-symbols:cloud-upload-outline-rounded"
          onClick={() => void api.sendToDc0().then(onChange, reportError)}
        >
          Отправить сейчас
        </Button>
      </div>
      <p className="px-2 pt-2 text-on-surface-variant">
        {[
          plural(sentRenders, 'рендер', 'рендера', 'рендеров'),
          plural(savedProjects, 'проект', 'проекта', 'проектов'),
          pending > 0 && `в очереди ${pending}`,
          failed > 0 && `не принято ${failed}`,
          lastSentAt && `последняя отправка ${formatAgo(lastSentAt)}`,
        ].filter(Boolean).join(' · ')}
      </p>
      {error && (
        <p className="flex items-start gap-2 px-2 pt-2 text-small text-error">
          <Icon name="material-symbols:error-outline-rounded" size={16} />
          {error}
        </p>
      )}
    </section>
  );
}

function Backups({ status, onChange }: { status: Dc0DTO; onChange(status: Dc0DTO): void }) {
  const [list, setList] = useState<Dc0BackupDTO[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [confirming, setConfirming] = useState<{ title: string; text: string; versions: string[] } | null>(null);
  const { restore, connection } = status;

  const load = () => {
    setLoading(true);
    api.dc0Backups().then(setList, reportError).finally(() => setLoading(false));
  };
  const start = (versions: string[]) => {
    setConfirming(null);
    api.restoreFromDc0(versions).then(onChange, reportError);
  };
  const lost = list?.filter((project) => !project.exists) ?? [];

  return (
    <section className="rounded-3xl bg-surface-container-low p-4">
      <div className="flex flex-wrap items-center gap-3 px-2">
        <h2 className="grow text-title">Восстановление</h2>
        {lost.length > 1 && (
          <Button
            variant="tonal"
            disabled={restore?.running}
            onClick={() => start(lost.map((project) => project.versions[0]!.id))}
          >
            Вернуть все пропавшие ({lost.length})
          </Button>
        )}
        <Button variant="text" icon="material-symbols:refresh-rounded" disabled={loading || !connection?.materializerKey} onClick={load}>
          {loading ? 'Читаю…' : 'Показать бэкапы'}
        </Button>
      </div>
      {!connection?.materializerKey && (
        <p className="px-2 pt-2 text-on-surface-variant">Чтобы читать бэкапы обратно, добавьте ключ материализатора.</p>
      )}
      {restore && (
        <div className="px-2 pt-3">
          <p className="pb-1 text-small">
            {restore.running ? `Восстанавливаю: ${restore.done} из ${restore.total}` : `Восстановлено проектов: ${restore.restored} из ${restore.total}`}
          </p>
          {restore.running && <LinearProgress value={null} />}
          {restore.error && <p className="text-small text-error">{restore.error}</p>}
        </div>
      )}
      {list?.length === 0 && <p className="px-2 pt-2 text-on-surface-variant">В DC0 пока нет ни одной копии.</p>}
      <ul className="pt-2">
        {list?.map((project) => (
          <li key={project.projectId} className="flex flex-wrap items-center gap-3 px-2 py-1">
            <span className="min-w-0 grow truncate">{project.name}</span>
            <span className="text-small text-on-surface-variant">{project.exists ? 'есть на сервере' : 'удалён'}</span>
            <select
              aria-label={`Версия проекта «${project.name}»`}
              id={`version-${project.projectId}`}
              className={cx(FIELD, 'text-small')}
            >
              {project.versions.map((version) => (
                <option key={version.id} value={version.id}>
                  {new Date(version.savedAt).toLocaleString('ru')} · {plural(version.nodes, 'нода', 'ноды', 'нод')}
                </option>
              ))}
            </select>
            <Button
              variant="text"
              disabled={restore?.running}
              onClick={() => {
                const version = (document.getElementById(`version-${project.projectId}`) as HTMLSelectElement).value;
                if (!project.exists) return start([version]);
                setConfirming({
                  title: 'Восстановить копию?',
                  text: `«${project.name}» уже есть на сервере. Он не изменится: выбранная версия появится рядом отдельным проектом.`,
                  versions: [version],
                });
              }}
            >
              Восстановить
            </Button>
          </li>
        ))}
      </ul>
      {confirming && (
        <ConfirmDialog
          title={confirming.title}
          text={confirming.text}
          action="Восстановить"
          onClose={() => setConfirming(null)}
          onConfirm={() => start(confirming.versions)}
        />
      )}
    </section>
  );
}
