import type { AssetDTO } from '@remppeg/protocol';
import { useReactFlow } from '@xyflow/react';
import { useRef, useState } from 'react';
import { describeMedia } from '../lib/format.ts';
import { addNode, useEditor } from '../store/editor.ts';
import { removeAsset, upload } from '../store/session.ts';
import { Button, EmptyState, Icon, IconButton, LinearProgress } from '../ui/controls.tsx';
import { ConfirmDialog } from '../ui/overlays.tsx';
import { KIND } from './kinds.ts';

export const ASSET_MIME = 'application/x-remppeg-asset';

export function MediaPanel() {
  const assets = useEditor((state) => state.assets);
  const picker = useRef<HTMLInputElement>(null);
  const [doomed, setDoomed] = useState<AssetDTO | null>(null);
  const list = Object.values(assets).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const inUse = useEditor((state) => state.nodes.filter((node) => node.data.params.asset === doomed?.id).length);

  return (
    <div className="flex min-h-0 grow flex-col">
      <div className="p-3 pt-1">
        <Button variant="tonal" icon="material-symbols:upload-rounded" className="w-full" onClick={() => picker.current?.click()}>
          Загрузить файлы
        </Button>
        <input
          ref={picker}
          type="file"
          multiple
          hidden
          accept="video/*,audio/*,image/*,.mkv"
          onChange={(event) => {
            for (const file of event.target.files ?? []) void upload(file);
            event.target.value = '';
          }}
        />
      </div>
      {list.length === 0 ? (
        <EmptyState
          icon="material-symbols:perm-media-outline-rounded"
          title="Медиатека пуста"
          text="Загрузите видео, звук или картинки. Их можно бросить и прямо на холст."
        />
      ) : (
        <ul className="min-h-0 overflow-y-auto px-2 pb-2">
          {list.map((asset) => <AssetRow key={asset.id} asset={asset} onDelete={() => setDoomed(asset)} />)}
        </ul>
      )}
      {doomed && (
        <ConfirmDialog
          title="Удалить файл?"
          text={`«${doomed.name}» исчезнет из медиатеки без возможности восстановления.${inUse > 0 ? ' Он используется на холсте, и эти ноды останутся без источника.' : ''}`}
          action="Удалить"
          onClose={() => setDoomed(null)}
          onConfirm={() => {
            void removeAsset(doomed.id);
            setDoomed(null);
          }}
        />
      )}
    </div>
  );
}

function AssetRow({ asset, onDelete }: { asset: AssetDTO; onDelete(): void }) {
  const flow = useReactFlow();
  const progress = useEditor((state) => state.uploads[asset.id]);
  const { artifact, kind } = asset;
  const thumb = artifact && 'thumbUrl' in artifact && kind !== 'audio' ? artifact.thumbUrl : undefined;
  const place = () => {
    if (!kind) return;
    const center = flow.screenToFlowPosition({ x: innerWidth / 2 - 140, y: innerHeight / 2 - 120 });
    addNode(`source.${kind}`, center, { asset: asset.id });
  };
  return (
    <li
      draggable={asset.status === 'ready'}
      onDragStart={(event) => {
        event.dataTransfer.setData(ASSET_MIME, asset.id);
        event.dataTransfer.effectAllowed = 'copy';
      }}
      className="group flex items-center gap-3 rounded-2xl p-2 hover:bg-on-surface/5"
    >
      <button
        type="button"
        disabled={asset.status !== 'ready'}
        onClick={place}
        title="Добавить на холст"
        className="flex h-12 w-16 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-surface-container-highest"
        style={kind ? { color: KIND[kind].color } : undefined}
      >
        {thumb ? (
          <img src={thumb} alt="" draggable={false} className="size-full object-cover" />
        ) : (
          <Icon name={kind ? KIND[kind].icon : 'material-symbols:hourglass-empty-rounded'} />
        )}
      </button>
      <div className="min-w-0 grow">
        <p className="truncate text-label" title={asset.name}>{asset.name}</p>
        {asset.status === 'ready' && artifact && 's3Key' in artifact ? (
          <p className="truncate text-small text-outline">{describeMedia(artifact).slice(0, 2).join(' · ')}</p>
        ) : asset.status === 'error' ? (
          <p className="truncate text-small text-error" title={asset.error ?? ''}>{asset.error}</p>
        ) : (
          <div className="pt-2"><LinearProgress value={progress ?? null} /></div>
        )}
      </div>
      <IconButton
        size="sm"
        icon="material-symbols:delete-outline-rounded"
        label="Удалить файл"
        onClick={onDelete}
        className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
      />
    </li>
  );
}
