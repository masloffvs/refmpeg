import { isMediaKind, sourcePorts, targetPorts, visibleOutputs, visiblePorts, type PortKind } from '@remppeg/node-sdk';
import { OUTPUT_TYPE, registry } from '@remppeg/nodes';
import type { NodeStateDTO, OutputsDTO } from '@remppeg/protocol';
import { Handle, Position, useConnection, type NodeProps } from '@xyflow/react';
import type { CSSProperties } from 'react';
import { realEnd, type FolderNode } from '../lib/folders.ts';
import { formatNumber } from '../lib/format.ts';
import { definitionOf, linksOf, setParam, useDefinition, useEditor, type FlowNode } from '../store/editor.ts';
import { cx, Icon, LinearProgress } from '../ui/controls.tsx';
import { KIND } from './kinds.ts';
import { ParamControl } from './ParamControl.tsx';
import { ScrubPreview, type MediaDTO } from './Preview.tsx';

const mediaOf = (outputs: OutputsDTO | null | undefined): MediaDTO[] =>
  Object.values(outputs ?? {}).filter((artifact): artifact is MediaDTO => isMediaKind(artifact.kind));

export function NodeCard({ id, data, selected }: NodeProps<FlowNode>) {
  const definition = useDefinition(data.type, data.params)!;
  const state = useEditor((s) => s.states[id]);
  const issues = useEditor((s) => s.issues[id]);
  const remembered = useEditor((s) => s.previews[id]);
  const links = useEditor((s) => linksOf(s.edges).get(id) ?? '').split('|');
  const assetId = typeof data.params.asset === 'string' ? data.params.asset : '';
  const asset = useEditor((s) => s.assets[assetId]);
  const upload = useEditor((s) => s.uploads[assetId]);

  const known = state?.outputs ?? remembered;
  const produced = visibleOutputs(sourcePorts(definition), links, Object.keys(known ?? {}), { ...definition.defaults, ...data.params });
  // Output Response hands its results to the caller, not to nodes of this canvas.
  const outputs = data.type === OUTPUT_TYPE ? [] : produced;
  const inputs = visiblePorts(targetPorts(definition), links);
  const main = produced[0]?.kind ?? 'video';
  const isValue = definition.meta.category === 'value' || !isMediaKind(main);
  const isSource = definition.meta.category === 'source';
  const files = mediaOf(known);
  const media = files[0];
  // The one param of a neural network that is edited all the time.
  const prompt =
    definition.meta.category === 'ai' || definition.meta.category === 'character'
      ? Object.entries(definition.params).find(([, { control }]) => control.type === 'text' && control.multiline)
      : undefined;
  // Placing sources or drawing a curve by eye is the whole point of these, so they are on the card too.
  const visual = Object.entries(definition.params).find(([, { control }]) => control.type === 'scene' || control.type === 'equalizer');
  const busy = state?.status === 'processing';
  const pending = asset?.status === 'uploading' || asset?.status === 'processing';
  const failure = !pending && state?.status === 'error' ? state.error : null;

  return (
    <article
      className={cx(
        'w-70 rounded-3xl bg-surface-container outline-2 -outline-offset-2 transition-[outline-color]',
        selected ? 'outline-primary' : failure ? 'outline-error/60' : 'outline-transparent',
      )}
    >
      <header className="node-drag flex cursor-grab items-center gap-3 px-3 pt-3 pb-2 active:cursor-grabbing">
        <span
          className="flex size-9 shrink-0 items-center justify-center rounded-xl"
          style={{
            color: KIND[main].color,
            background: `color-mix(in srgb, ${KIND[main].color} 16%, transparent)`,
          }}
        >
          <Icon name={definition.meta.icon} />
        </span>
        <h3 className="min-w-0 grow truncate text-title">{definition.meta.title}</h3>
        {definition.runtime !== 'inline' && <StatusChip state={state} issue={issues?.[0]} />}
      </header>

      {isMediaKind(main) && (
        <div className="node-drag px-2">
          {files.length > 1 && files.every((file) => file.kind === 'image') ? (
            <div className={cx('grid grid-cols-2 gap-1 overflow-hidden rounded-2xl', !state?.outputs && 'opacity-40')}>
              {files.map((file) => (
                <img key={file.hash} src={file.thumbUrl} alt="" draggable={false} className="aspect-square size-full object-cover" />
              ))}
            </div>
          ) : media ? (
            <ScrubPreview artifact={media} dimmed={!state?.outputs} />
          ) : (
            <Placeholder icon={definition.meta.icon} text={asset ? asset.name : (issues?.[0] ?? 'Ещё не рендерилось')} />
          )}
        </div>
      )}
      {(busy || pending) && (
        <div className="px-3 pt-2">
          {/* Most models do not say how far they are. */}
          <LinearProgress
            value={busy ? (definition.runtime === 'remote' && !state.job?.progress ? null : (state.job?.progress ?? 0)) : (upload ?? null)}
          />
          {pending && (
            <p className="pt-1 text-small text-on-surface-variant">
              {asset.status === 'uploading' ? `Загрузка ${Math.round(upload ?? 0)}%` : 'Анализ файла…'}
            </p>
          )}
        </div>
      )}
      {failure && (
        <p className="mx-3 mt-2 line-clamp-3 rounded-xl bg-error-container px-3 py-2 text-small break-words whitespace-pre-line text-on-error-container">
          {failure}
        </p>
      )}

      {prompt && !links.includes(`param:${prompt[0]}`) && (
        <div className="px-3 pt-2">
          <ParamControl
            param={{ ...prompt[1], description: undefined }}
            value={data.params[prompt[0]] ?? prompt[1].default}
            linked={false}
            onChange={(value) => setParam(id, prompt[0], value)}
          />
        </div>
      )}

      {visual && (
        <div className="px-3 pt-2">
          <ParamControl
            nodeId={id}
            param={{ ...visual[1], description: undefined }}
            value={data.params[visual[0]] ?? visual[1].default}
            linked={false}
            onChange={(value) => setParam(id, visual[0], value)}
          />
        </div>
      )}

      {!prompt && (isValue || isSource) && Object.keys(definition.params).length > 0 && (
        <div className="flex flex-col gap-2 px-3 pt-2">
          {Object.entries(definition.params).map(([name, param]) => (
            <ParamControl
              key={name}
              param={param}
              value={data.params[name] ?? param.default}
              linked={links.includes(`param:${name}`)}
              onChange={(value) => setParam(id, name, value)}
            />
          ))}
        </div>
      )}

      <div className="flex justify-between gap-4 pt-1.5 pb-2.5">
        <ul className="min-w-0">
          {inputs.map((port) => {
            const linked = links.includes(port.handle);
            const value = port.source === 'param' && !linked && port.name !== prompt?.[0] ? (data.params[port.name] ?? undefined) : undefined;
            return (
              <PortRow
                key={port.handle}
                side="left"
                node={id}
                handle={port.handle}
                kind={port.kind}
                accepts={port.accepts}
                linked={linked}
                label={port.label}
                muted={port.optional && !linked}
                {...(value !== undefined && !isValue ? { value: display(value) } : {})}
              />
            );
          })}
        </ul>
        <ul className="min-w-0">
          {outputs.map((port) => {
            const artifact = state?.outputs?.[port.name];
            return (
              <PortRow
                key={port.handle}
                side="right"
                node={id}
                handle={port.handle}
                kind={port.kind}
                accepts={[port.kind]}
                linked={links.includes(port.handle)}
                label={port.label}
                {...(artifact && 'value' in artifact ? { value: display(artifact.value) } : {})}
              />
            );
          })}
        </ul>
      </div>
    </article>
  );
}

const display = (value: unknown) =>
  typeof value === 'number' ? formatNumber(value) : String(value).replace(/\s+/g, ' ');

function Placeholder({ icon, text }: { icon: string; text: string }) {
  return (
    <div className="flex aspect-video flex-col items-center justify-center gap-2 rounded-2xl bg-surface-container-low px-4 text-center text-outline">
      <Icon name={icon} size={28} />
      <span className="node-note line-clamp-2 text-small break-all">{text}</span>
    </div>
  );
}

export function PortRow({ side, node, handle, kind, accepts, linked, label, value, muted }: {
  side: 'left' | 'right';
  node: string;
  handle: string;
  kind: PortKind;
  accepts: readonly PortKind[];
  linked: boolean;
  label: string;
  value?: string;
  muted?: boolean;
}) {
  const type = side === 'left' ? 'target' : 'source';
  // Only what decides the highlight, so a moving pointer does not re-render every node.
  const compatible = useConnection((connection) => {
    if (!connection.inProgress) return true;
    const from = connection.fromHandle;
    // A port on a collapsed folder stands for a port of one of its nodes.
    const [fromNode, fromId] = realEnd(from.nodeId, from.id);
    const [ownNode, ownHandle] = realEnd(node, handle);
    if (fromNode === ownNode) return fromId === ownHandle;
    if (from.type === type) return false;
    const carrier = connection.fromNode as unknown as FlowNode | FolderNode;
    const owner = carrier.type === 'folder' ? useEditor.getState().nodes.find((n) => n.id === fromNode) : carrier;
    const other = definitionOf(owner);
    if (!other) return false;
    return from.type === 'source'
      ? accepts.includes(sourcePorts(other).find((port) => port.handle === fromId)?.kind ?? 'string')
      : (targetPorts(other).find((port) => port.handle === fromId)?.accepts.includes(kind) ?? false);
  });
  return (
    <li className={cx('relative flex h-7 items-center gap-2 px-4', side === 'right' && 'justify-end')}>
      <Handle
        type={type}
        id={handle}
        position={side === 'left' ? Position.Left : Position.Right}
        title={accepts.map((accepted) => KIND[accepted].label).join(' / ')}
        data-connected={linked}
        data-compatible={compatible}
        className="port-handle"
        style={{ '--port': KIND[kind].color } as CSSProperties}
      />
      <span className={cx('truncate text-small', muted ? 'text-outline' : 'text-on-surface-variant')}>{label}</span>
      {value !== undefined && <span className="max-w-24 truncate font-mono text-small text-on-surface">{value}</span>}
    </li>
  );
}

const STATUS = {
  waiting: { icon: 'material-symbols:hourglass-empty-rounded', label: 'Ждёт', tone: 'text-on-surface-variant' },
  queued: { icon: 'material-symbols:schedule-outline-rounded', label: 'В очереди', tone: 'text-on-surface-variant' },
  completed: { icon: 'material-symbols:check-rounded', label: 'Готово', tone: 'text-port-audio' },
  cached: { icon: 'material-symbols:bolt-rounded', label: 'Кэш', tone: 'text-port-audio' },
  error: { icon: 'material-symbols:error-outline-rounded', label: 'Ошибка', tone: 'text-error' },
} as const;

const DRAFT = { icon: 'material-symbols:draft-outline-rounded', label: 'Черновик', tone: 'text-tertiary' };

export function StatusChip({ state, issue }: { state: NodeStateDTO | undefined; issue: string | undefined }) {
  const status = state?.status ?? 'idle';
  if (status === 'processing') {
    const progress = Math.round(state?.job?.progress ?? 0);
    return (
      <span className="font-mono text-small text-primary" title={state?.job?.worker ? `Воркер ${state.job.worker}` : undefined}>
        {/* ffmpeg is done, but the thumbnail and the upload are not. */}
        {progress === 100 ? 'Сохраняю' : progress === 0 ? 'В работе' : `${progress}%`}
      </span>
    );
  }
  if (status === 'idle' || status === 'canceled') {
    return issue ? (
      <span title={issue} className="text-outline">
        <Icon name="material-symbols:warning-outline-rounded" size={18} />
      </span>
    ) : (
      <span title="Нужен рендер" className="size-2 rounded-full bg-outline-variant" />
    );
  }
  const made = status === 'completed' || status === 'cached';
  const { icon, label, tone } = made && state?.draft ? DRAFT : STATUS[status];
  return (
    <span className={cx('flex items-center gap-1 text-small', tone)}>
      <Icon name={icon} size={16} />
      {label}
    </span>
  );
}
