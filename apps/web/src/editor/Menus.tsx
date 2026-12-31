import { useReactFlow } from '@xyflow/react';
import { registry } from '@remppeg/nodes';
import {
  addConnectedNode, addNode, addToFolder, duplicateNodes, groupNodes, removeEdge, removeNodes, selectedNodes, setParam,
  takeOut, toggleFolder, ungroup, useDefinition, useEditor,
} from '../store/editor.ts';
import { run } from '../store/session.ts';
import { closeMenu, openPicker, openRemotion, renaming, useUi } from '../store/ui.ts';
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
      ) : menu.type === 'folder' ? (
        <FolderItems folderId={menu.folderId} act={act} />
      ) : menu.type === 'selection' ? (
        <SelectionItems act={act} />
      ) : (
        <NodeItems nodeId={menu.nodeId} act={act} />
      )}
    </Popup>
  );
}

function SelectionItems({ act }: { act(action: () => void): () => void }) {
  const chosen = selectedNodes();
  return (
    <>
      <MenuItem icon="material-symbols:create-new-folder-outline-rounded" label={`Объединить в папку (${chosen.length})`} hint="Ctrl G" onClick={act(() => groupNodes(chosen))} />
      <MenuItem icon="material-symbols:content-copy-outline-rounded" label="Дублировать" hint="Ctrl D" onClick={act(() => duplicateNodes(chosen))} />
      <MenuItem icon="material-symbols:delete-outline-rounded" label="Удалить" hint="Del" danger onClick={act(() => removeNodes(chosen))} />
    </>
  );
}

function FolderItems({ folderId, act }: { folderId: string; act(action: () => void): () => void }) {
  const folder = useEditor((state) => state.folders.find((candidate) => candidate.id === folderId));
  const nodes = useEditor((state) => state.nodes);
  if (!folder) return null;
  const outside = selectedNodes().filter((id) => !folder.nodes.includes(id));
  // Rendering the last nodes renders everything that leads to them.
  const rendered = nodes
    .filter((node) => folder.nodes.includes(node.id) && registry.get(node.data.type)?.runtime !== 'inline')
    .map((node) => node.id);
  return (
    <>
      {rendered.length > 0 && (
        <>
          <MenuItem icon="material-symbols:play-arrow-rounded" label="Рендер папки" onClick={act(() => void run(rendered))} />
          <MenuItem icon="material-symbols:draft-outline-rounded" label="Черновик папки" onClick={act(() => void run(rendered, false, true))} />
        </>
      )}
      <MenuItem
        icon={folder.collapsed ? 'material-symbols:expand-content-rounded' : 'material-symbols:collapse-content-rounded'}
        label={folder.collapsed ? 'Развернуть' : 'Свернуть'}
        onClick={act(() => toggleFolder(folderId))}
      />
      <MenuItem icon="material-symbols:edit-outline-rounded" label="Переименовать" onClick={act(() => renaming(folderId))} />
      {outside.length > 0 && (
        <MenuItem icon="material-symbols:create-new-folder-outline-rounded" label={`Добавить выделенные (${outside.length})`} onClick={act(() => addToFolder(folderId, outside))} />
      )}
      <MenuItem icon="material-symbols:content-copy-outline-rounded" label="Дублировать папку" onClick={act(() => duplicateNodes(folder.nodes))} />
      <MenuItem icon="material-symbols:folder-off-outline-rounded" label="Разгруппировать" hint="Ctrl Shift G" onClick={act(() => ungroup(folderId))} />
      <MenuItem icon="material-symbols:delete-outline-rounded" label="Удалить вместе с нодами" danger onClick={act(() => removeNodes(folder.nodes))} />
    </>
  );
}

function NodeItems({ nodeId, act }: { nodeId: string; act(action: () => void): () => void }) {
  const node = useEditor((state) => state.nodes.find((candidate) => candidate.id === nodeId));
  const definition = useDefinition(node?.data.type, node?.data.params);
  const filed = useEditor((state) => state.folders.some((folder) => folder.nodes.includes(nodeId)));
  if (!node || !definition) return null;
  // A right click on one of several selected nodes means all of them.
  const chosen = node.selected ? selectedNodes() : [nodeId];
  const worker = definition.runtime !== 'inline';
  return (
    <>
      {worker && (
        <>
          <MenuItem icon="material-symbols:play-arrow-rounded" label="Рендер до этой ноды" onClick={act(() => void run([nodeId]))} />
          <MenuItem icon="material-symbols:draft-outline-rounded" label="Черновик до этой ноды" onClick={act(() => void run([nodeId], false, true))} />
          <MenuItem icon="material-symbols:refresh-rounded" label="Пересчитать без кэша" onClick={act(() => void run([nodeId], true))} />
        </>
      )}
      <MenuItem icon="material-symbols:content-copy-outline-rounded" label="Дублировать" hint="Ctrl D" onClick={act(() => duplicateNodes([nodeId]))} />
      <MenuItem
        icon="material-symbols:create-new-folder-outline-rounded"
        label={chosen.length > 1 ? `Объединить в папку (${chosen.length})` : 'Объединить в папку'}
        hint="Ctrl G"
        onClick={act(() => groupNodes(chosen))}
      />
      {filed && (
        <MenuItem icon="material-symbols:folder-off-outline-rounded" label="Убрать из папки" onClick={act(() => takeOut(chosen))} />
      )}
      {worker && Object.keys(definition.params).length > 0 && (
        <MenuItem
          icon="material-symbols:settings-backup-restore-rounded"
          label="Сбросить параметры"
          onClick={act(() =>
            Object.entries(definition.defaults)
              // An account and the fields are not settings to put back.
              .filter(([name]) => !['account', 'fields'].includes(definition.params[name]?.control.type ?? ''))
              .forEach(([name, value]) => setParam(nodeId, name, value)),
          )}
        />
      )}
      <MenuItem icon="material-symbols:delete-outline-rounded" label="Удалить" hint="Del" danger onClick={act(() => removeNodes([nodeId]))} />
    </>
  );
}
