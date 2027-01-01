import type { CatalogModelDTO } from '@remppeg/protocol';
import { useEffect, useState } from 'react';
import { api } from '../lib/api.ts';
import { navigate } from '../lib/router.ts';
import { addConnectedNode, addNode, learnModels, useEditor } from '../store/editor.ts';
import { closePicker, reportError, useUi, type Picker } from '../store/ui.ts';
import { Button, cx, Icon, LinearProgress } from '../ui/controls.tsx';
import { Dialog } from '../ui/overlays.tsx';

const PROVIDERS = [
  { id: 'fal', label: 'fal.ai' },
  { id: 'replicate', label: 'Replicate' },
  { id: 'huggingface', label: 'Hugging Face' },
  { id: 'apipass', label: 'ApiPass' },
  { id: 'tooken', label: 'Tooken' },
] as const;
type Provider = (typeof PROVIDERS)[number]['id'];

/** Accepts what people paste: a page of the model or its name. */
function exactModel(text: string): { provider: Provider | null; model: string } | null {
  const url = /^(?:https?:\/\/)?(?:www\.)?(fal\.ai\/models|replicate\.com|huggingface\.co|apipass\.dev\/model)\/([^?#\s]+)/.exec(text.trim());
  if (url) {
    const path = url[2]!.replace(/\/+$/, '');
    const name = path.split('/').slice(0, 2).join('/');
    if (url[1] === 'replicate.com') return { provider: 'replicate', model: name };
    if (url[1] === 'huggingface.co') return { provider: 'huggingface', model: name };
    // Their page is `group/maker_model` for the model `maker/model`.
    if (url[1] === 'apipass.dev/model') return { provider: 'apipass', model: path.split('/').at(-1)!.replaceAll('_', '/') };
    return { provider: 'fal', model: path.replace(/\/(api|playground|examples)$/, '') };
  }
  return /^[\w.-]+(\/[\w.-]+)+$/.test(text.trim()) ? { provider: null, model: text.trim() } : null;
}

export function ModelPicker() {
  const picker = useUi((state) => state.picker);
  return picker && <PickerDialog picker={picker} />;
}

function PickerDialog({ picker }: { picker: Picker }) {
  const accounts = useEditor((state) => state.accounts);
  // The catalogue that can already be used comes first.
  const [provider, setProvider] = useState<Provider>(
    () => PROVIDERS.find(({ id }) => accounts.some((account) => account.provider === id))?.id ?? 'fal',
  );
  const [text, setText] = useState('');
  const [found, setFound] = useState<{ key: string; models: CatalogModelDTO[]; error: string | null } | null>(null);
  const [adding, setAdding] = useState<string | null>(null);
  const exact = exactModel(text);
  const query = exact ? exact.model : text.trim();
  const source = exact?.provider ?? provider;
  const key = `${source} ${query}`;

  useEffect(() => {
    let stale = false;
    const timer = window.setTimeout(
      () =>
        api.searchModels(source, query).then(
          (models) => !stale && setFound({ key, models, error: null }),
          (error: Error) => !stale && setFound({ key, models: [], error: error.message }),
        ),
      query ? 350 : 0,
    );
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [key, source, query]);

  const add = async (from: Provider, model: string) => {
    if (adding) return;
    setAdding(model);
    try {
      const manifest = await api.addModel(from, model);
      learnModels([manifest]);
      if (picker.end) addConnectedNode(manifest.type, picker.position, picker.end);
      else addNode(manifest.type, picker.position);
      closePicker();
    } catch (error) {
      reportError(error);
      setAdding(null);
    }
  };

  const loading = found?.key !== key;
  const models = found?.models ?? [];
  return (
    <Dialog title="Модели нейросетей" wide onClose={closePicker}>
      <div className="flex flex-wrap items-center gap-2 pt-4">
        <div role="radiogroup" aria-label="Каталог" className="flex gap-2">
          {PROVIDERS.map(({ id, label }) => (
            <button
              key={id}
              type="button"
              role="radio"
              aria-checked={source === id}
              onClick={() => {
                setProvider(id);
                if (exact?.provider) setText('');
              }}
              className={cx(
                'state-layer h-10 rounded-full px-4 text-label',
                source === id
                  ? 'bg-secondary-container text-on-secondary-container'
                  : 'text-on-surface-variant outline -outline-offset-1 outline-outline-variant',
              )}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="relative min-w-56 grow">
          <Icon name="material-symbols:search-rounded" className="absolute top-1/2 left-3 -translate-y-1/2 text-on-surface-variant" />
          <input
            type="search"
            autoFocus
            aria-label="Найти модель"
            placeholder="Название, задача или ссылка на модель"
            value={text}
            onChange={(event) => setText(event.target.value)}
            className="h-10 w-full rounded-full bg-surface-container-highest pr-3 pl-10 outline-none placeholder:text-on-surface-variant focus:ring-2 focus:ring-primary"
          />
        </div>
      </div>
      <div className="h-1 pt-2">{(loading || adding) && <LinearProgress value={null} />}</div>
      <div className="mt-2 -mr-3 h-[min(32rem,60vh)] overflow-y-auto pr-3">
        {exact && !models.some((model) => model.model === exact.model) && (
          <Button
            variant="tonal"
            icon="material-symbols:add-rounded"
            className="mb-2 max-w-full"
            disabled={adding !== null}
            onClick={() => void add(source, exact.model)}
          >
            <span className="truncate">Добавить {exact.model}</span>
          </Button>
        )}
        {!loading && found.error && (
          <div className="flex flex-col items-start gap-3 rounded-2xl bg-surface-container-highest p-4">
            <p>{found.error}</p>
            <Button variant="tonal" icon="material-symbols:key-outline-rounded" onClick={() => navigate('/keys')}>Ключи</Button>
          </div>
        )}
        {!loading && !found.error && models.length === 0 && (
          <p className="py-10 text-center text-on-surface-variant">Ничего не нашлось</p>
        )}
        <ul aria-label="Найденные модели" className={cx('grid gap-2 sm:grid-cols-2', loading && 'opacity-50')}>
          {models.map((model) => (
            <li key={`${model.provider}:${model.model}`}>
              <button
                type="button"
                disabled={adding !== null}
                title={model.description}
                onClick={() => void add(model.provider, model.model)}
                className={cx(
                  'state-layer flex w-full gap-3 rounded-2xl bg-surface-container p-2 text-left',
                  adding && adding !== model.model && 'opacity-50',
                )}
              >
                <Cover url={model.imageUrl} />
                <span className="flex min-w-0 flex-col py-0.5">
                  <span className="truncate text-label">{model.title}</span>
                  <span className="truncate font-mono text-small text-outline">{model.model}</span>
                  <span className="truncate text-small text-on-surface-variant">{model.category || model.description}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      </div>
    </Dialog>
  );
}

function Cover({ url }: { url: string | null }) {
  const [broken, setBroken] = useState(false);
  return (
    <span className="flex size-16 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-surface-container-highest text-outline">
      {url && !broken ? (
        <img src={url} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setBroken(true)} className="size-full object-cover" />
      ) : (
        <Icon name="material-symbols:neurology-outline-rounded" size={24} />
      )}
    </span>
  );
}
