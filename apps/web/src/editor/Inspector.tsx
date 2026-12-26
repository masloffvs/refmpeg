import { registry } from '@remppeg/nodes';
import { api } from '../lib/api.ts';
import { describeMedia } from '../lib/format.ts';
import { selectOnly, setParam, useEditor } from '../store/editor.ts';
import { run } from '../store/session.ts';
import { Button, Icon, IconButton } from '../ui/controls.tsx';
import { firstMedia } from './NodeCard.tsx';
import { ParamControl } from './ParamControl.tsx';
import { Player } from './Preview.tsx';

export function Inspector({ projectName }: { projectName: string }) {
  const node = useEditor((state) => {
    const selected = state.nodes.filter((candidate) => candidate.selected);
    return selected.length === 1 ? selected[0]! : null;
  });
  const id = node?.id ?? '';
  const state = useEditor((s) => s.states[id]);
  const issues = useEditor((s) => s.issues[id]);
  const linked = useEditor((s) =>
    s.edges.filter((edge) => edge.target === id).map((edge) => edge.targetHandle).join('|'),
  ).split('|');
  const definition = registry.get(node?.data.type ?? '');
  if (!node || !definition) return null;

  const media = firstMedia(state?.outputs);
  const output = Object.entries(state?.outputs ?? {}).find(([, artifact]) => artifact === media)?.[0];
  const params = Object.entries(definition.params);
  const worker = definition.runtime === 'worker';

  return (
    <aside
      aria-label="Инспектор"
      className="absolute top-20 right-4 z-10 flex max-h-[calc(100%-6rem)] w-84 max-w-[calc(100vw-2rem)] flex-col rounded-3xl bg-surface-container-low"
    >
      <header className="flex items-start gap-2 pt-3 pr-2 pl-5">
        <div className="min-w-0 grow pt-1.5">
          <h2 className="truncate text-title">{definition.meta.title}</h2>
          <p className="text-small text-on-surface-variant">{definition.meta.description}</p>
        </div>
        <IconButton icon="material-symbols:close-rounded" label="Закрыть инспектор" onClick={() => selectOnly(null)} />
      </header>
      <div className="flex min-h-0 flex-col gap-4 overflow-y-auto px-5 pt-4 pb-5">
        {media && (
          <div>
            <Player artifact={media} />
            <p className="pt-2 font-mono text-small text-outline">{describeMedia(media).join(' · ')}</p>
          </div>
        )}
        {issues && (
          <ul className="flex flex-col gap-1 rounded-2xl bg-surface-container-high px-4 py-3 text-small text-on-surface-variant">
            {issues.map((issue) => (
              <li key={issue} className="flex items-center gap-2">
                <Icon name="material-symbols:warning-outline-rounded" size={16} className="text-port-image" />
                {issue}
              </li>
            ))}
          </ul>
        )}
        {state?.status === 'error' && state.error && (
          <pre className="max-h-48 overflow-auto rounded-2xl bg-error-container px-4 py-3 font-mono text-small whitespace-pre-wrap text-on-error-container">
            {state.error}
          </pre>
        )}
        {params.map(([name, param]) => (
          <ParamControl
            key={`${id}.${name}`}
            nodeId={id}
            param={param}
            value={node.data.params[name] ?? param.default}
            linked={linked.includes(`param:${name}`)}
            onChange={(value) => setParam(id, name, value)}
          />
        ))}
        {params.length === 0 && <p className="text-on-surface-variant">У этой ноды нет настроек.</p>}
      </div>
      {(worker || (media && output && state?.inputHash)) && (
        <footer className="flex gap-2 px-5 pt-3 pb-5">
          {worker && (
            <Button
              variant="tonal"
              icon="material-symbols:play-arrow-rounded"
              className="grow"
              disabled={!!issues}
              onClick={() => void run([id])}
            >
              Рендер до сюда
            </Button>
          )}
          {worker && media && output && state?.inputHash && (
            <a
              href={api.downloadUrl(state.inputHash, output, `${projectName} — ${definition.meta.title}`)}
              title="Скачать результат"
              aria-label="Скачать результат"
              className="state-layer flex size-10 shrink-0 items-center justify-center rounded-full bg-primary text-on-primary"
            >
              <Icon name="material-symbols:download-rounded" />
            </a>
          )}
        </footer>
      )}
    </aside>
  );
}
