import { isMediaKind } from '@remppeg/node-sdk';
import { INPUT_TYPE, OUTPUT_TYPE } from '@remppeg/nodes';
import { api } from '../lib/api.ts';
import { describeMedia } from '../lib/format.ts';
import { selectOnly, setParam, useDefinition, useEditor } from '../store/editor.ts';
import { run } from '../store/session.ts';
import { openRemotion } from '../store/ui.ts';
import { Button, Icon, IconButton } from '../ui/controls.tsx';
import { CallHelp } from './CallHelp.tsx';
import { ParamControl } from './ParamControl.tsx';
import { Player, type MediaDTO } from './Preview.tsx';
import { UnfoldRecipe } from './UnfoldRecipe.tsx';

export function Inspector({ projectId, projectName }: { projectId: string; projectName: string }) {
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
  const definition = useDefinition(node?.data.type, node?.data.params);
  if (!node || !definition) return null;

  // The database keeps outputs in an order of its own.
  const order = Object.keys(definition.outputs);
  const outputs = Object.entries(state?.outputs ?? {}).sort(([a], [b]) => order.indexOf(a) - order.indexOf(b));
  const files = outputs.filter((entry): entry is [string, MediaDTO] => isMediaKind(entry[1].kind));
  const strings = outputs.flatMap(([name, artifact]) => (artifact.kind === 'string' && artifact.value ? [[name, artifact.value] as const] : []));
  // The recipe is for the machine: it is offered as a button instead.
  const recipe = node.data.type === 'reels.format' ? strings.find(([name]) => name === 'recipe')?.[1] : undefined;
  const texts = strings.filter(([name]) => !(recipe && name === 'recipe'));
  // Read here: the compiler lifts `state!.inputHash` out of a closure into the render, where there may be no state.
  const inputHash = state?.inputHash;
  const download = (output: string) =>
    api.downloadUrl(inputHash!, output, `${projectName} — ${definition.meta.title}`);
  const params = Object.entries(definition.params);
  const worker = definition.runtime !== 'inline';

  return (
    <aside
      aria-label="Инспектор"
      className="absolute top-20 right-4 z-10 flex max-h-[calc(100%-6rem)] w-84 max-w-[calc(100vw-2rem)] flex-col rounded-3xl bg-surface-container-low"
    >
      <header className="flex items-start gap-2 pt-3 pr-2 pl-5">
        <div className="min-w-0 grow pt-1.5">
          <h2 className="truncate text-title">{definition.meta.title}</h2>
          <p className="line-clamp-4 text-small whitespace-pre-line text-on-surface-variant">{definition.meta.description}</p>
        </div>
        <IconButton icon="material-symbols:close-rounded" label="Закрыть инспектор" onClick={() => selectOnly(null)} />
      </header>
      <div className="flex min-h-0 flex-col gap-4 overflow-y-auto px-5 pt-4 pb-5">
        {files.map(([name, media]) => (
          <div key={name}>
            <Player artifact={media} />
            <p className="flex items-center gap-2 pt-2 font-mono text-small text-outline">
              <span className="grow">{describeMedia(media).join(' · ')}</span>
              {worker && files.length > 1 && inputHash && (
                <a href={download(name)} title="Скачать" aria-label={`Скачать ${definition.outputs[name]?.label ?? name}`} className="text-primary">
                  <Icon name="material-symbols:download-rounded" size={18} />
                </a>
              )}
            </p>
          </div>
        ))}
        {definition.meta.category !== 'value' &&
          texts.map(([name, value]) => (
            <div key={name}>
              <h3 className="pb-1 text-label text-on-surface-variant">{definition.outputs[name]?.label ?? name}</h3>
              <p className="max-h-64 overflow-y-auto rounded-2xl bg-surface-container-high px-4 py-3 break-words whitespace-pre-wrap select-text">
                {value}
              </p>
            </div>
          ))}
        {recipe && <UnfoldRecipe recipe={String(recipe)} projectName={projectName} />}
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
        {definition.meta.category === 'remotion' && (
          <Button variant="tonal" icon="material-symbols:help-outline-rounded" className="shrink-0" onClick={() => openRemotion(null)}>
            Как подготовить проект
          </Button>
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
        {(node.data.type === INPUT_TYPE || node.data.type === OUTPUT_TYPE) && <CallHelp projectId={projectId} />}
      </div>
      {worker && (
        <footer className="flex gap-2 px-5 pt-3 pb-5">
          <Button
            variant="tonal"
            icon="material-symbols:play-arrow-rounded"
            className="grow"
            disabled={!!issues}
            onClick={() => void run([id])}
          >
            {definition.runtime === 'remote' ? 'Запустить' : 'Рендер до сюда'}
          </Button>
          {files[0] && inputHash && (
            <a
              href={download(files[0][0])}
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
