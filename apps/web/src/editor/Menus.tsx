import { useReactFlow } from '@xyflow/react';
import {
  addConnectedNode, addNode, duplicateNodes, removeEdge, removeNodes, setParam, useDefinition, useEditor,
} from '../store/editor.ts';
import { run } from '../store/session.ts';
import { closeMenu, openPicker, openRemotion, useUi } from '../store/ui.ts';
import { MenuItem, Popup } from '../ui/overlays.tsx';
import { NodeCatalog } from './NodeCatalog.tsx';

export function Menus() {
  const menu = useUi((state) => state.menu);
  const flow = useReactFlow();
  if (!menu) return null;

  if (menu.type === 'add') {
    return (
      <Popup at={menu.at} onClose={closeMenu} className="flex max-h-[min(28rem,80vh)] w-72 flex-col">
        <NodeCatalog
          autoFocus
          end={menu.end}
          onUpload={() => {
            openRemotion({ position: flow.screenToFlowPosition(menu.at), end: menu.end });
            closeMenu();
          }}
          onBrowse={() => {
            openPicker({ position: flow.screenToFlowPosition(menu.at), end: menu.end });
            closeMenu();
          }}
          onPick={(type) => {
            const position = flow.screenToFlowPosition(menu.at);
            if (menu.end) addConnectedNode(type, position, menu.end);
            else addNode(type, position);
            closeMenu();
          }}
        />
      </Popup>
    );
  }
  const act = (action: () => void) => () => {
    closeMenu();
    action();
  };
  return (
    <Popup at={menu.at} onClose={closeMenu} className="w-72 py-2">
      {menu.type === 'edge' ? (
        <MenuItem icon="material-symbols:link-off-rounded" label="Удалить связь" danger onClick={act(() => removeEdge(menu.edgeId))} />
      ) : (
        <NodeItems nodeId={menu.nodeId} act={act} />
      )}
    </Popup>
  );
}

function NodeItems({ nodeId, act }: { nodeId: string; act(action: () => void): () => void }) {
  const node = useEditor((state) => state.nodes.find((candidate) => candidate.id === nodeId));
  const definition = useDefinition(node?.data.type);
  if (!node || !definition) return null;
  const worker = definition.runtime !== 'inline';
  return (
    <>
      {worker && (
        <>
          <MenuItem icon="material-symbols:play-arrow-rounded" label="Рендер до этой ноды" onClick={act(() => void run([nodeId]))} />
          <MenuItem icon="material-symbols:refresh-rounded" label="Пересчитать без кэша" onClick={act(() => void run([nodeId], true))} />
        </>
      )}
      <MenuItem icon="material-symbols:content-copy-outline-rounded" label="Дублировать" hint="Ctrl D" onClick={act(() => duplicateNodes([nodeId]))} />
      {worker && Object.keys(definition.params).length > 0 && (
        <MenuItem
          icon="material-symbols:settings-backup-restore-rounded"
          label="Сбросить параметры"
          onClick={act(() =>
            Object.entries(definition.defaults)
              .filter(([name]) => definition.params[name]?.control.type !== 'account')
              .forEach(([name, value]) => setParam(nodeId, name, value)),
          )}
        />
      )}
      <MenuItem icon="material-symbols:delete-outline-rounded" label="Удалить" hint="Del" danger onClick={act(() => removeNodes([nodeId]))} />
    </>
  );
}
