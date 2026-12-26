import { PROVIDERS, type KeyAccountDTO, type KeyDTO, type ProviderId } from '@remppeg/protocol';
import { useEffect, useState, type FormEvent } from 'react';
import { api } from '../lib/api.ts';
import { formatAgo, plural } from '../lib/format.ts';
import { navigate } from '../lib/router.ts';
import { notify, reportError } from '../store/ui.ts';
import { Button, cx, EmptyState, Icon, IconButton } from '../ui/controls.tsx';
import { ConfirmDialog, Dialog } from '../ui/overlays.tsx';

const FIELD =
  'h-10 min-w-0 rounded-xl bg-surface-container-highest px-3 outline-none placeholder:text-outline focus:ring-2 focus:ring-primary';
const MASKED = '[-webkit-text-security:disc]';
const PROXY_HINT = 'socks5://логин:пароль@адрес:порт';
const countries = new Intl.DisplayNames(['ru'], { type: 'region' });
const providerIds = Object.keys(PROVIDERS) as ProviderId[];

export function KeysPage() {
  const [accounts, setAccounts] = useState<KeyAccountDTO[] | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    api.keyAccounts().then(setAccounts, (error: Error) => setFailure(error.message));
  }, []);

  const put = (account: KeyAccountDTO) =>
    setAccounts((list) =>
      list?.some(({ id }) => id === account.id)
        ? list.map((known) => (known.id === account.id ? account : known))
        : [...(list ?? []), account],
    );
  const drop = (id: string) => setAccounts((list) => list?.filter((account) => account.id !== id) ?? null);
  const button = <Button icon="material-symbols:add-rounded" onClick={() => setCreating(true)}>Новый аккаунт</Button>;

  return (
    <main className="mx-auto h-full max-w-4xl overflow-y-auto px-6 py-10">
      <title>Ключи — remppeg</title>
      <header className="flex items-center gap-3 pb-3">
        <IconButton icon="material-symbols:arrow-back-rounded" label="К проектам" onClick={() => navigate('/')} />
        <h1 className="grow text-headline">Ключи</h1>
        {accounts && accounts.length > 0 && button}
      </header>
      <p className="max-w-2xl pb-8 text-on-surface-variant">
        Аккаунт — это отдельный бюджет у провайдера. Ключи внутри аккаунта работают по очереди, а если один
        упёрся в лимит, его подменяет следующий. В чужой бюджет запрос не уходит никогда.
      </p>
      {failure && (
        <EmptyState icon="material-symbols:cloud-off-outline-rounded" title="Не удалось загрузить ключи" text={failure} />
      )}
      {accounts?.length === 0 && (
        <EmptyState
          icon="material-symbols:key-outline-rounded"
          title="Ключей пока нет"
          text="Добавьте аккаунт fal.ai, Gemini или другого сервиса и положите в него ключи."
        >
          {button}
        </EmptyState>
      )}
      {providerIds.map((provider) => {
        const own = accounts?.filter((account) => account.provider === provider) ?? [];
        return own.length > 0 && (
          <section key={provider} className="pb-8">
            <h2 className="pb-3 text-title text-on-surface-variant">{PROVIDERS[provider].label}</h2>
            <ul className="grid gap-4">
              {own.map((account) => (
                <AccountCard key={account.id} account={account} onChange={put} onDelete={() => drop(account.id)} />
              ))}
            </ul>
          </section>
        );
      })}
      {creating && (
        <NewAccountDialog
          onClose={() => setCreating(false)}
          onCreated={(account) => {
            setCreating(false);
            put(account);
          }}
        />
      )}
    </main>
  );
}

function AccountCard({ account, onChange, onDelete }: {
  account: KeyAccountDTO;
  onChange(account: KeyAccountDTO): void;
  onDelete(): void;
}) {
  const [name, setName] = useState(account.name);
  const [secret, setSecret] = useState('');
  const [adding, setAdding] = useState(false);
  const [doomed, setDoomed] = useState<'account' | 'proxy' | KeyDTO | null>(null);
  const page = PROVIDERS[account.provider].keys;

  const rename = () => {
    const next = name.trim();
    if (!next || next === account.name) return setName(account.name);
    api.renameKeyAccount(account.id, next).then(onChange, (error) => {
      setName(account.name);
      reportError(error);
    });
  };
  const add = (event: FormEvent) => {
    event.preventDefault();
    setAdding(true);
    api
      .addKey(account.id, secret.trim())
      .then((updated) => {
        setSecret('');
        onChange(updated);
      }, reportError)
      .finally(() => setAdding(false));
  };
  const remove = () => {
    setDoomed(null);
    if (doomed === 'account') api.deleteKeyAccount(account.id).then(onDelete, reportError);
    else if (doomed === 'proxy') api.setProxy(account.id, null).then(onChange, reportError);
    else if (doomed) {
      api
        .deleteKey(doomed.id)
        .then(() => onChange({ ...account, keys: account.keys.filter(({ id }) => id !== doomed.id) }), reportError);
    }
  };

  return (
    <li className="rounded-3xl bg-surface-container-low p-4">
      <div className="flex items-center gap-2 pb-2">
        <input
          aria-label="Название аккаунта"
          value={name}
          maxLength={60}
          onChange={(event) => setName(event.target.value)}
          onBlur={rename}
          onKeyDown={(event) => event.key === 'Enter' && event.currentTarget.blur()}
          className="h-9 min-w-0 grow rounded-lg bg-transparent px-2 text-title outline-none hover:bg-on-surface/5 focus:ring-2 focus:ring-primary"
        />
        <span className="text-small whitespace-nowrap text-on-surface-variant">
          {plural(account.keys.length, 'ключ', 'ключа', 'ключей')}
        </span>
        <IconButton
          size="sm"
          icon="material-symbols:delete-outline-rounded"
          label={`Удалить аккаунт «${account.name}»`}
          onClick={() => setDoomed('account')}
        />
      </div>
      <ProxyRow account={account} onChange={onChange} onDelete={() => setDoomed('proxy')} />
      <ul>
        {account.keys.map((key) => (
          <KeyRow
            key={key.id}
            value={key}
            checkable={account.provider !== 'other'}
            onChange={onChange}
            onDelete={() => setDoomed(key)}
          />
        ))}
      </ul>
      <form onSubmit={add} className="flex flex-wrap items-center gap-2 pt-2">
        {/* Not type=password: browsers would offer to save the key as a password of this site. */}
        <input
          aria-label="Новый ключ"
          placeholder="Вставьте ключ"
          autoComplete="off"
          spellCheck={false}
          value={secret}
          onChange={(event) => setSecret(event.target.value)}
          className={cx(FIELD, MASKED, 'grow font-mono')}
        />
        <Button type="submit" variant="tonal" disabled={adding || secret.trim() === ''}>
          {adding ? 'Проверяю…' : 'Добавить'}
        </Button>
        {page && (
          <a
            href={page}
            target="_blank"
            rel="noreferrer"
            className="state-layer inline-flex h-10 items-center gap-2 rounded-full px-3 text-label text-primary"
          >
            Где взять
            <Icon name="material-symbols:open-in-new-rounded" size={16} />
          </a>
        )}
      </form>
      {doomed && (
        <ConfirmDialog
          {...(doomed === 'account'
            ? {
                title: 'Удалить аккаунт?',
                text: `«${account.name}» исчезнет вместе со всеми ключами. У провайдера они останутся действующими.`,
                action: 'Удалить',
              }
            : doomed === 'proxy'
              ? {
                  title: 'Отключить прокси?',
                  text: `Запросы «${account.name}» пойдут напрямую, и сервис увидит настоящий адрес сервера.`,
                  action: 'Отключить',
                }
              : {
                  title: 'Удалить ключ?',
                  text: `Ключ …${doomed.hint} выйдет из ротации. У провайдера он останется действующим.`,
                  action: 'Удалить',
                })}
          onClose={() => setDoomed(null)}
          onConfirm={remove}
        />
      )}
    </li>
  );
}

function ProxyRow({ account, onChange, onDelete }: {
  account: KeyAccountDTO;
  onChange(account: KeyAccountDTO): void;
  onDelete(): void;
}) {
  const { proxy } = account;
  const [editing, setEditing] = useState(false);
  const [address, setAddress] = useState('');
  const [busy, setBusy] = useState(false);
  const wait = (answer: Promise<KeyAccountDTO>) => {
    setBusy(true);
    return answer
      .then((updated) => {
        onChange(updated);
        return updated;
      })
      .finally(() => setBusy(false));
  };
  const save = (event: FormEvent) => {
    event.preventDefault();
    wait(api.setProxy(account.id, address.trim())).then(() => {
      setAddress('');
      setEditing(false);
    }, reportError);
  };

  if (editing) {
    return (
      <form onSubmit={save} className="flex flex-wrap items-center gap-2 pb-2">
        <input
          autoFocus
          aria-label="Прокси"
          placeholder={PROXY_HINT}
          autoComplete="off"
          spellCheck={false}
          value={address}
          onChange={(event) => setAddress(event.target.value)}
          onKeyDown={(event) => event.key === 'Escape' && setEditing(false)}
          className={cx(FIELD, 'grow font-mono')}
        />
        <Button variant="text" onClick={() => setEditing(false)}>Отмена</Button>
        <Button type="submit" variant="tonal" disabled={busy || address.trim() === ''}>
          {busy ? 'Проверяю…' : 'Подключить'}
        </Button>
      </form>
    );
  }
  if (!proxy) {
    return (
      <button
        type="button"
        onClick={() => setEditing(true)}
        className="state-layer mb-1 flex h-8 items-center gap-2 rounded-full px-2 text-small text-on-surface-variant"
      >
        <Icon name="material-symbols:vpn-lock-outline-rounded" size={16} />
        Подключить через прокси
      </button>
    );
  }
  const country = proxy.exit?.country;
  return (
    <div className="flex min-h-9 flex-wrap items-center gap-x-3 px-2 text-small">
      <Icon
        name="material-symbols:vpn-lock-outline-rounded"
        size={16}
        className={proxy.error ? 'text-error' : 'text-port-audio'}
      />
      <span className="font-mono">{proxy.address}</span>
      <span className={cx('min-w-0 grow truncate', proxy.error ? 'text-error' : 'text-on-surface-variant')}>
        {proxy.error ?? [country && countries.of(country), proxy.exit?.ip].filter(Boolean).join(' · ')}
      </span>
      <IconButton
        size="sm"
        icon="material-symbols:refresh-rounded"
        label="Проверить прокси"
        disabled={busy}
        onClick={() => void wait(api.checkProxy(account.id)).catch(reportError)}
      />
      <IconButton size="sm" icon="material-symbols:edit-outline-rounded" label="Сменить прокси" onClick={() => setEditing(true)} />
      <IconButton size="sm" icon="material-symbols:close-rounded" label="Отключить прокси" onClick={onDelete} />
    </div>
  );
}

const STATE = {
  ok: { icon: 'material-symbols:check-circle-outline-rounded', label: 'Работает', tone: 'text-port-audio' },
  unchecked: { icon: 'material-symbols:help-outline-rounded', label: 'Не проверен', tone: 'text-on-surface-variant' },
  resting: { icon: 'material-symbols:hourglass-empty-rounded', label: 'Отдыхает', tone: 'text-tertiary' },
  invalid: { icon: 'material-symbols:error-outline-rounded', label: 'Не работает', tone: 'text-error' },
} as const;

function KeyRow({ value, checkable, onChange, onDelete }: {
  value: KeyDTO;
  checkable: boolean;
  onChange(account: KeyAccountDTO): void;
  onDelete(): void;
}) {
  const [checking, setChecking] = useState(false);
  const { icon, label, tone } = STATE[value.state];
  const until = value.restUntil && new Date(value.restUntil).toLocaleTimeString('ru', { hour: '2-digit', minute: '2-digit' });
  const check = () => {
    setChecking(true);
    api
      .checkKey(value.id)
      .then((account) => {
        onChange(account);
        const key = account.keys.find(({ id }) => id === value.id);
        if (key?.state === 'ok') notify(`Ключ …${key.hint} работает`);
      }, reportError)
      .finally(() => setChecking(false));
  };
  return (
    <li className="flex min-h-11 flex-wrap items-center gap-x-3 px-2 py-1">
      <span className="font-mono">•••• {value.hint}</span>
      <span className={cx('flex items-center gap-1 text-small', tone)}>
        <Icon name={icon} size={16} />
        {until ? `${label} до ${until}` : label}
      </span>
      <span className="min-w-0 grow truncate text-small text-on-surface-variant" title={value.error ?? undefined}>
        {value.error ?? (value.lastUsedAt ? `использован ${formatAgo(value.lastUsedAt)}` : '')}
      </span>
      {checkable && (
        <IconButton
          size="sm"
          icon="material-symbols:refresh-rounded"
          label={`Проверить ключ …${value.hint}`}
          disabled={checking}
          onClick={check}
        />
      )}
      <IconButton
        size="sm"
        icon="material-symbols:close-rounded"
        label={`Удалить ключ …${value.hint}`}
        onClick={onDelete}
      />
    </li>
  );
}

function NewAccountDialog({ onClose, onCreated }: { onClose(): void; onCreated(account: KeyAccountDTO): void }) {
  const [provider, setProvider] = useState<ProviderId>('fal');
  const [name, setName] = useState('');
  const [proxy, setProxy] = useState('');
  const [saving, setSaving] = useState(false);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    api.createKeyAccount(provider, name.trim(), proxy.trim() || null).then(onCreated, (error) => {
      setSaving(false);
      reportError(error);
    });
  };
  return (
    <Dialog title="Новый аккаунт" onClose={onClose}>
      <form onSubmit={submit}>
        <div role="radiogroup" aria-label="Провайдер" className="flex flex-wrap gap-2 pt-4">
          {providerIds.map((id) => (
            <button
              key={id}
              type="button"
              role="radio"
              aria-checked={provider === id}
              onClick={() => setProvider(id)}
              className={cx(
                'state-layer h-8 rounded-lg px-3 text-label',
                provider === id
                  ? 'bg-secondary-container text-on-secondary-container'
                  : 'text-on-surface-variant outline -outline-offset-1 outline-outline-variant',
              )}
            >
              {PROVIDERS[id].label}
            </button>
          ))}
        </div>
        <input
          autoFocus
          aria-label="Название"
          placeholder="Название бюджета, например «Клиент А»"
          value={name}
          maxLength={60}
          onChange={(event) => setName(event.target.value)}
          className={cx(FIELD, 'mt-4 w-full')}
        />
        <input
          aria-label="Прокси (необязательно)"
          placeholder={PROXY_HINT}
          autoComplete="off"
          spellCheck={false}
          value={proxy}
          onChange={(event) => setProxy(event.target.value)}
          className={cx(FIELD, 'mt-2 w-full font-mono')}
        />
        <p className="px-1 pt-2 text-small text-on-surface-variant">
          Прокси необязателен. Нужен, если сервис не работает в вашей стране: тогда через него пойдут все
          запросы аккаунта, включая проверку ключей.
        </p>
        <div className="mt-6 flex justify-end gap-2">
          <Button variant="text" onClick={onClose}>Отмена</Button>
          <Button type="submit" disabled={saving || name.trim() === ''}>
            {saving && proxy ? 'Проверяю прокси…' : 'Создать'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
