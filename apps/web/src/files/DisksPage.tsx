import type { CleanupResultDTO, CleanupSettingsDTO, DiskUsageDTO, StorageDTO } from '@remppeg/protocol';
import { useCallback, useEffect, useState } from 'react';
import { api } from '../lib/api.ts';
import { copyText } from '../lib/clipboard.ts';
import { formatBytes, plural } from '../lib/format.ts';
import { notify, reportError } from '../store/ui.ts';
import { Button, cx, EmptyState, Icon, IconButton, LinearProgress, Switch } from '../ui/controls.tsx';
import { ConfirmDialog } from '../ui/overlays.tsx';
import { FIELD, StoragePage } from './shared.tsx';

const ADD_DISK = 'sudo ~/refmpeg/deploy/add-disk.sh /dev/sdb data1';
const files = (count: number) => plural(count, 'файл', 'файла', 'файлов');

interface Volume {
  /** Null is the system disk. */
  name: string | null;
  total: number;
  free: number;
  used: DiskUsageDTO;
  primary: boolean;
  connected: boolean;
  mounted: boolean;
}

function Bar({ disk }: { disk: Volume }) {
  const ours = disk.used.renders + disk.used.uploads + disk.used.other;
  const parts = [
    ['Рендеры', disk.used.renders, 'bg-primary'],
    ['Загрузки', disk.used.uploads, 'bg-tertiary'],
    ['Остальное редактора', disk.used.other, 'bg-secondary'],
    ['Система и чужое', Math.max(0, disk.total - disk.free - ours), 'bg-outline'],
  ] as const;
  return (
    <>
      <div className="flex h-3 overflow-hidden rounded-full bg-surface-container-highest">
        {parts.map(([name, size, color]) => <div key={name} className={color} style={{ width: `${(size / disk.total) * 100}%` }} />)}
      </div>
      <ul className="flex flex-wrap gap-x-4 gap-y-1 text-small text-on-surface-variant">
        {parts.filter(([, size]) => size > 0).map(([name, size, color]) => (
          <li key={name} className="flex items-center gap-1.5">
            <span className={cx('size-2 rounded-full', color)} />
            {name} {formatBytes(size)}
          </li>
        ))}
      </ul>
    </>
  );
}

export function DisksPage() {
  const [state, setState] = useState<StorageDTO | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [moveTo, setMoveTo] = useState<{ disk: string | null } | null>(null);

  const load = useCallback(
    () => api.storage().then((now) => { setState(now); setFailure(null); }, (error: Error) => setFailure(error.message)),
    [],
  );
  useEffect(() => void load(), [load]);
  // A move goes on in the background, so the page asks how far it got.
  const moving = state?.move?.running ?? false;
  useEffect(() => {
    if (!moving) return;
    const timer = setInterval(load, 1500);
    return () => clearInterval(timer);
  }, [moving, load]);

  const act = (work: Promise<StorageDTO>, done?: string) => {
    setBusy(true);
    work
      .then((now) => {
        setState(now);
        if (done) notify(done);
      }, reportError)
      .finally(() => setBusy(false));
  };

  const volumes: Volume[] = state
    ? [
        { name: null, ...state.system, connected: true, mounted: true },
        ...state.disks,
      ]
    : [];
  const title = (name: string | null) => (name === null ? 'Системный диск' : `Диск ${name}`);

  return (
    <StoragePage title="Диски и место" note="Куда редактор складывает файлы, сколько где занято и как освободить место.">
      {failure && <EmptyState icon="material-symbols:cloud-off-outline-rounded" title="Не удалось узнать про диски" text={failure} />}
      {!state && !failure && <LinearProgress value={null} />}
      {state && (
        <div className="flex flex-col gap-4">
          {state.move && (state.move.running || state.move.error) && (
            <section aria-live="polite" className={cx('flex flex-col gap-2 rounded-3xl p-4', state.move.error ? 'bg-error-container text-on-error-container' : 'bg-surface-container')}>
              <p className="text-label">
                {state.move.error
                  ? `Перенос остановился: ${state.move.error}`
                  : `Переношу на ${title(state.move.to).toLowerCase()}: ${state.move.done} из ${state.move.total}, ${formatBytes(state.move.bytes)} из ${formatBytes(state.move.totalBytes)}`}
              </p>
              {state.move.running && <LinearProgress value={state.move.totalBytes ? (state.move.bytes / state.move.totalBytes) * 100 : null} />}
            </section>
          )}
          {state.missing.map((name) => (
            <section key={name} role="alert" className="flex flex-wrap items-center gap-3 rounded-3xl bg-error-container p-4 text-on-error-container">
              <Icon name="material-symbols:warning-outline-rounded" size={24} />
              <p className="grow">Диск {name} не виден: он отмонтирован или отключён. Файлы на нём пока недоступны.</p>
              <Button variant="text" className="text-on-error-container" onClick={() => act(api.removeDisk(name))}>Забыть</Button>
            </section>
          ))}

          {volumes.map((disk) => {
            const ours = disk.used.renders + disk.used.uploads + disk.used.other;
            return (
              <section key={disk.name ?? ''} aria-label={title(disk.name)} className="flex flex-col gap-3 rounded-3xl bg-surface-container-low p-4">
                <div className="flex flex-wrap items-center gap-3">
                  <Icon name={disk.name === null ? 'material-symbols:dns-outline-rounded' : 'material-symbols:hard-drive-outline-rounded'} size={28} />
                  <div className="grow">
                    <h2 className="text-title">{title(disk.name)}</h2>
                    <p className="text-small text-on-surface-variant">
                      Свободно {formatBytes(disk.free)} из {formatBytes(disk.total)}
                      {!disk.mounted && ' · это папка на системном диске, а не отдельный диск'}
                    </p>
                  </div>
                  {disk.primary && <span className="rounded-lg bg-secondary-container px-3 py-1 text-small text-on-secondary-container">Новые файлы пишутся сюда</span>}
                </div>
                {disk.connected && <Bar disk={disk} />}
                <div className="flex flex-wrap justify-end gap-2">
                  {!disk.connected && (
                    <Button icon="material-symbols:add-rounded" disabled={busy} onClick={() => act(api.connectDisk(disk.name!), 'Диск подключён')}>Подключить</Button>
                  )}
                  {disk.connected && disk.name !== null && ours === 0 && (
                    <Button variant="text" disabled={busy || moving} onClick={() => act(api.removeDisk(disk.name!), 'Диск отключён')}>Отключить</Button>
                  )}
                  {disk.connected && volumes.some((other) => other !== disk && other.connected && other.used.renders + other.used.uploads + other.used.other > 0) && (
                    <Button variant="tonal" disabled={busy || moving} onClick={() => setMoveTo({ disk: disk.name })}>Перенести все файлы сюда</Button>
                  )}
                  {disk.connected && !disk.primary && (
                    <Button disabled={busy} onClick={() => act(api.setPrimaryDisk(disk.name))}>Писать новые файлы сюда</Button>
                  )}
                </div>
              </section>
            );
          })}

          <Cleanup onDone={load} />
          <AutoCleanup settings={state.settings} onSave={(settings) => act(api.saveCleanupSettings(settings), 'Сохранено')} />

          <section className="flex flex-col gap-2 rounded-3xl bg-surface-container-low p-4">
            <h2 className="text-title">Как добавить диск</h2>
            <ol className="list-inside list-decimal text-on-surface-variant">
              <li>Добавить серверу пустой диск (в Hyper-V: настройки машины, «Жёсткий диск», новый VHDX).</li>
              <li>На сервере найти его командой <code className="font-mono">lsblk</code> и подготовить командой ниже: вместо sdb его имя.</li>
              <li>Он появится здесь: нажать «Подключить», потом «Писать новые файлы сюда».</li>
            </ol>
            <div className="flex items-center gap-2 rounded-xl bg-surface-container-highest px-3 py-2">
              <code className="grow overflow-x-auto font-mono text-small whitespace-nowrap">{ADD_DISK}</code>
              <IconButton size="sm" icon="material-symbols:content-copy-outline-rounded" label="Скопировать команду" onClick={() => copyText(ADD_DISK).then(() => notify('Скопировано'), reportError)} />
            </div>
            <p className="text-small text-outline">Команда форматирует только совсем пустой диск и отказывается от любого, на котором что-то есть.</p>
          </section>
        </div>
      )}
      {moveTo && (
        <ConfirmDialog
          title={`Перенести всё на ${title(moveTo.disk).toLowerCase()}?`}
          text="Файлы копируются по одному, оригинал удаляется после проверки копии. Редактором можно пользоваться дальше; то, что нужно идущим рендерам, останется на месте."
          action="Перенести"
          onConfirm={() => {
            setMoveTo(null);
            act(api.moveFiles(moveTo.disk));
          }}
          onClose={() => setMoveTo(null)}
        />
      )}
    </StoragePage>
  );
}

function Cleanup({ onDone }: { onDone(): void }) {
  const [renders, setRenders] = useState(true);
  const [uploads, setUploads] = useState(false);
  const [days, setDays] = useState(7);
  const [keepUsed, setKeepUsed] = useState(true);
  const [found, setFound] = useState<CleanupResultDTO | null>(null);
  const [busy, setBusy] = useState(false);
  const rules = { renders, uploads, olderThanDays: days, keepUsed };
  // What was counted is for the rules it was counted with.
  const change = <T,>(set: (value: T) => void) => (value: T) => {
    set(value);
    setFound(null);
  };

  const run = (dryRun: boolean) => {
    setBusy(true);
    api
      .cleanup({ ...rules, dryRun })
      .then((result) => {
        if (dryRun) return setFound(result);
        setFound(null);
        notify(`Удалено: ${files(result.count)}, ${formatBytes(result.bytes)}`);
        onDone();
      }, reportError)
      .finally(() => setBusy(false));
  };
  const check = (label: string, checked: boolean, set: (value: boolean) => void) => (
    <label className="flex items-center gap-3">
      <input type="checkbox" className="size-4 accent-primary" checked={checked} onChange={(event) => change(set)(event.target.checked)} />
      {label}
    </label>
  );

  return (
    <section aria-label="Очистка" className="flex flex-col gap-3 rounded-3xl bg-surface-container-low p-4">
      <h2 className="text-title">Очистка</h2>
      {check('Результаты рендеров', renders, setRenders)}
      {check('…но оставить те, что ноды показывают сейчас', keepUsed, setKeepUsed)}
      {check('Загрузки, которых нет ни на одном холсте (и файлы из HTTP-вызовов)', uploads, setUploads)}
      <label className="flex items-center gap-3">
        Только старше
        <input type="number" min={0} max={3650} value={days} onChange={(event) => change(setDays)(Math.max(0, event.target.valueAsNumber || 0))} className={cx(FIELD, 'w-24')} />
        дней
      </label>
      <div className="flex flex-wrap items-center justify-end gap-3">
        {found && <span className="grow text-on-surface-variant">{found.count === 0 ? 'Удалять нечего.' : `Уйдёт ${files(found.count)}, освободится ${formatBytes(found.bytes)}.`}</span>}
        <Button variant="tonal" disabled={busy || (!renders && !uploads)} onClick={() => run(true)}>Посчитать</Button>
        <Button variant="danger" disabled={busy || !found?.count} onClick={() => run(false)}>Удалить</Button>
      </div>
    </section>
  );
}

function AutoCleanup({ settings, onSave }: { settings: CleanupSettingsDTO; onSave(settings: CleanupSettingsDTO): void }) {
  const [draft, setDraft] = useState(settings);
  const number = (label: string, key: 'days' | 'minFreeGb', unit: string) => (
    <label className="flex flex-wrap items-center gap-3">
      {label}
      <input
        type="number"
        min={0}
        value={draft[key]}
        onChange={(event) => setDraft({ ...draft, [key]: Math.max(0, event.target.valueAsNumber || 0) })}
        className={cx(FIELD, 'w-24')}
      />
      {unit}
    </label>
  );
  const changed = JSON.stringify(draft) !== JSON.stringify(settings);

  return (
    <section aria-label="Автоочистка" className="flex flex-col gap-3 rounded-3xl bg-surface-container-low p-4">
      <div className="flex items-center gap-3">
        <h2 className="grow text-title">Автоочистка</h2>
        <Switch label="Автоочистка" checked={draft.auto} onChange={(auto) => setDraft({ ...draft, auto })} />
      </div>
      <p className="text-small text-on-surface-variant">
        Раз в десять минут удаляет старые результаты рендеров, которые ноды сейчас не показывают. Загрузки не трогает никогда.
        На системном диске рендеры и без неё живут 30 дней.
      </p>
      {number('Удалять рендеры старше', 'days', 'дней (0: по возрасту не удалять)')}
      {number('Держать свободными хотя бы', 'minFreeGb', 'ГБ (0: не следить)')}
      <div className="flex justify-end">
        <Button disabled={!changed} onClick={() => onSave(draft)}>Сохранить</Button>
      </div>
    </section>
  );
}
