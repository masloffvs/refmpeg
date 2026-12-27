import {
  Background, BackgroundVariant, ConnectionLineType, Controls, MiniMap, NodeChangeset, ReactFlow, SelectionMode,
  useReactFlow, useViewportStore, type FinalConnectionState, type FitViewOptions,
} from '@xyflow/react';
import { sourcePorts } from '@remppeg/node-sdk';
import { registry } from '@remppeg/nodes';
import type { Viewport } from '@remppeg/protocol';
import type { DragEvent } from 'react';
import { folderOrigin, folderView, real, realEnd, type FolderNode as Folder } from '../lib/folders.ts';
import {
  addNode, canConnect, changeEdges, changeNodes, completeLink, connect, definitionOf, insertAdapter, moveNodes, remember,
  sizeFolder, useEditor, type FlowEdge, type FlowNode, type Link, type LooseEnd,
} from '../store/editor.ts';
import { setViewport, uploadToCanvas } from '../store/session.ts';
import { notify, openMenu } from '../store/ui.ts';
import { FolderNode } from './FolderNode.tsx';
import { KIND } from './kinds.ts';
import { ASSET_MIME } from './MediaPanel.tsx';
import { NodeCard } from './NodeCard.tsx';
import { NODE_MIME } from './NodeCatalog.tsx';
import { PortEdge } from './PortEdge.tsx';

const nodeTypes = { card: NodeCard, folder: FolderNode };
const edgeTypes = { port: PortEdge };
/** Room for the floating panels around the canvas. */
const FIT: FitViewOptions = { maxZoom: 1, padding: { top: '88px', right: '24px', bottom: '24px', left: '112px' } };
const nodeColor = (node: FlowNode | Folder) =>
  node.type === 'folder'
    ? 'var(--color-surface-container-highest)'
    : KIND[sourcePorts(definitionOf(node)!)[0]?.kind ?? 'video'].color;

/** Folders are not in the store: their moves become moves of the nodes inside. */
function onNodesChange(changes: NodeChangeset<FlowNode | Folder>): void {
  const { folders } = useEditor.getState();
  if (folders.length === 0) return changeNodes(changes as NodeChangeset<FlowNode>);
  const ids = new Set(folders.map((folder) => folder.id));
  const list = changes.toArray();
  const idOf = (change: (typeof list)[number]) => ('item' in change ? change.item?.id : change.id) ?? '';
  for (const change of list) {
    const folder = folders.find((candidate) => candidate.id === idOf(change));
    if (!folder) continue;
    if (change.type === 'dimensions' && change.dimensions && folder.collapsed) {
      sizeFolder(folder.id, change.dimensions);
    } else if (change.type === 'position' && change.position) {
      // Asked anew every time: several moves may arrive before the canvas draws again.
      const from = folderOrigin(folder, useEditor.getState().nodes);
      if (from) moveNodes(folder.nodes, { x: change.position.x - from.x, y: change.position.y - from.y });
    }
  }
  const rest = list.filter((change) => !ids.has(idOf(change)));
  if (rest.length > 0) changeNodes(new NodeChangeset(rest) as unknown as NodeChangeset<FlowNode>);
}

/** Below this zoom the small print cannot be read, so it is not drawn either. */
const FAR = 0.45;
/** From this many nodes on, only those in view are put into the page. */
const BIG = 60;

const pointOf = (event: MouseEvent | TouchEvent) => {
  const point = 'changedTouches' in event ? event.changedTouches[0]! : event;
  return { x: point.clientX, y: point.clientY };
};

/** Explains a refused link and offers the nodes that would make it possible. */
function explainRefusal(link: Link): void {
  const check = canConnect(link);
  if (check.ok) return;
  const adapters = check.mismatch ? registry.adapters(check.mismatch.from, check.mismatch.to) : [];
  notify(check.reason, {
    tone: adapters.length > 0 ? 'info' : 'error',
    actions: adapters.slice(0, 2).map((adapter) => ({
      label: `+ ${adapter.meta.title}`,
      run: () => insertAdapter(adapter.id, link),
    })),
  });
}

function finishConnection(event: MouseEvent | TouchEvent, state: FinalConnectionState): void {
  const from = state.fromHandle;
  if (state.isValid || !from?.id) return;
  const [node, handle] = realEnd(from.nodeId, from.id);
  const end: LooseEnd = { node, handle, type: from.type };
  const at = pointOf(event);

  if (state.toHandle?.id) {
    const [source, target] = from.type === 'source' ? [from, state.toHandle] : [state.toHandle, from];
    if (source.type === target.type) return;
    return explainRefusal(real({
      source: source.nodeId, sourceHandle: source.id!, target: target.nodeId, targetHandle: target.id!,
    }));
  }
  // Dropped on the body of a node: pick the port for the user.
  const over = document.elementFromPoint(at.x, at.y)?.closest<HTMLElement>('.react-flow__node')?.dataset.id;
  if (over === from.nodeId) return;
  if (!over) return openMenu({ type: 'add', at, end });
  const folder = useEditor.getState().folders.find((candidate) => candidate.id === over);
  let link: Link | null = null;
  for (const candidate of folder?.nodes ?? [over]) {
    link = candidate === end.node ? null : completeLink(end, candidate);
    if (link) break;
  }
  if (link) connect(link);
  else notify('У этой ноды нет подходящего порта', { tone: 'error' });
}

export function Canvas({ initialViewport }: { initialViewport: Viewport | null }) {
  const nodes = useEditor((state) => state.nodes);
  const edges = useEditor((state) => state.edges);
  const folders = useEditor((state) => state.folders);
  const sizes = useEditor((state) => state.folderSizes);
  const view = folderView(nodes, edges, folders, sizes);
  const flow = useReactFlow();
  // Only the answer, so that zooming does not re-render the canvas at every step.
  const far = useViewportStore((state) => state.transform[2] < FAR);

  const onDrop = (event: DragEvent) => {
    event.preventDefault();
    const position = flow.screenToFlowPosition({ x: event.clientX, y: event.clientY });
    const type = event.dataTransfer.getData(NODE_MIME);
    const assetId = event.dataTransfer.getData(ASSET_MIME);
    const asset = useEditor.getState().assets[assetId];
    if (type) addNode(type, position);
    else if (asset?.kind) addNode(`source.${asset.kind}`, position, { asset: asset.id });
    else if (event.dataTransfer.files.length > 0) uploadToCanvas(event.dataTransfer.files, position);
  };

  return (
    <ReactFlow<FlowNode | Folder, FlowEdge>
      nodes={view.nodes}
      edges={view.edges}
      className={far ? 'far' : ''}
      onlyRenderVisibleElements={!far && nodes.length > BIG}
      nodeTypes={nodeTypes}
      edgeTypes={edgeTypes}
      onNodesChange={onNodesChange}
      onEdgesChange={changeEdges}
      onConnect={(connection) => connect(real(connection as Link))}
      onConnectEnd={finishConnection}
      isValidConnection={(link) => canConnect(link).ok}
      onNodeDragStart={() => remember()}
      onSelectionDragStart={() => remember()}
      onBeforeDelete={async () => {
        remember();
        return true;
      }}
      onPaneContextMenu={(event) => {
        event.preventDefault();
        openMenu({ type: 'add', at: { x: event.clientX, y: event.clientY }, end: null });
      }}
      onNodeContextMenu={(event, node) => {
        event.preventDefault();
        const at = { x: event.clientX, y: event.clientY };
        openMenu(node.type === 'folder' ? { type: 'folder', at, folderId: node.id } : { type: 'node', at, nodeId: node.id });
      }}
      onSelectionContextMenu={(event) => {
        event.preventDefault();
        openMenu({ type: 'selection', at: { x: event.clientX, y: event.clientY } });
      }}
      onEdgeContextMenu={(event, edge) => {
        event.preventDefault();
        openMenu({ type: 'edge', at: { x: event.clientX, y: event.clientY }, edgeId: edge.id });
      }}
      onMoveEnd={(_, viewport) => setViewport(viewport)}
      onDrop={onDrop}
      onDragOver={(event) => {
        event.preventDefault();
        event.dataTransfer.dropEffect = 'copy';
      }}
      {...(initialViewport ? { defaultViewport: initialViewport } : { fitView: true, fitViewOptions: FIT })}
      forceColorMode="dark"
      minZoom={0.15}
      maxZoom={2}
      panOnScroll
      zoomOnDoubleClick={false}
      selectionMode={SelectionMode.Partial}
      deleteKeyCode={['Delete', 'Backspace']}
      connectionLineType={ConnectionLineType.Bezier}
      connectionLineStyle={{ stroke: 'var(--color-primary)', strokeWidth: 2 }}
      connectionRadius={28}
    >
      <Background variant={BackgroundVariant.Dots} gap={24} size={1.5} />
      <MiniMap<FlowNode | Folder>
        pannable
        zoomable
        nodeColor={nodeColor}
        nodeBorderRadius={24}
        position="bottom-left"
        style={{ width: 176, height: 104 }}
        className="!m-4 overflow-hidden !rounded-2xl !bg-surface-container-low max-md:!hidden"
      />
      <Controls
        showInteractive={false}
        fitViewOptions={FIT}
        position="bottom-left"
        orientation="horizontal"
        className="!m-4 !mb-32 overflow-hidden !rounded-full bg-surface-container-high text-on-surface-variant max-md:!mb-4 [&_button]:flex [&_button]:size-9 [&_button]:items-center [&_button]:justify-center [&_button:hover]:bg-on-surface/8 [&_svg]:size-3.5 [&_svg]:fill-current"
      />
    </ReactFlow>
  );
}
