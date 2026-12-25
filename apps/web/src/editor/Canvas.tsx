import {
  Background, BackgroundVariant, ConnectionLineType, Controls, MiniMap, ReactFlow, SelectionMode, useReactFlow,
  type FinalConnectionState, type FitViewOptions,
} from '@xyflow/react';
import { sourcePorts } from '@remppeg/node-sdk';
import { registry } from '@remppeg/nodes';
import type { Viewport } from '@remppeg/protocol';
import type { DragEvent } from 'react';
import {
  addNode, canConnect, changeEdges, changeNodes, completeLink, connect, insertAdapter, remember, useEditor,
  type FlowEdge, type FlowNode, type Link, type LooseEnd,
} from '../store/editor.ts';
import { setViewport, uploadToCanvas } from '../store/session.ts';
import { notify, openMenu } from '../store/ui.ts';
import { KIND } from './kinds.ts';
import { ASSET_MIME } from './MediaPanel.tsx';
import { NodeCard } from './NodeCard.tsx';
import { NODE_MIME } from './NodeCatalog.tsx';
import { PortEdge } from './PortEdge.tsx';

const nodeTypes = { card: NodeCard };
const edgeTypes = { port: PortEdge };
/** Room for the floating panels around the canvas. */
const FIT: FitViewOptions = { maxZoom: 1, padding: { top: '88px', right: '24px', bottom: '24px', left: '112px' } };
const nodeColor = (node: FlowNode) => KIND[sourcePorts(registry.get(node.data.type)!)[0]?.kind ?? 'video'].color;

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
  const end: LooseEnd = { node: from.nodeId, handle: from.id, type: from.type };
  const at = pointOf(event);

  if (state.toHandle?.id) {
    const [source, target] = end.type === 'source' ? [from, state.toHandle] : [state.toHandle, from];
    if (source.type === target.type) return;
    return explainRefusal({
      source: source.nodeId, sourceHandle: source.id!, target: target.nodeId, targetHandle: target.id!,
    });
  }
  // Dropped on the body of a node: pick the port for the user.
  const over = document.elementFromPoint(at.x, at.y)?.closest<HTMLElement>('.react-flow__node')?.dataset.id;
  if (over === from.nodeId) return;
  if (!over) return openMenu({ type: 'add', at, end });
  const link = completeLink(end, over);
  if (link) connect(link);
  else notify('У этой ноды нет подходящего порта', { tone: 'error' });
}

export function Canvas({ initialViewport }: { initialViewport: Viewport | null }) {
  const nodes = useEditor((state) => state.nodes);
  const edges = useEditor((state) => state.edges);
  const flow = useReactFlow();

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
    <ReactFlow<FlowNode, FlowEdge>
      nodes={nodes}
      edges={edges}
      nodeTypes={nodeTypes}
      edgeTypes={edgeTypes}
      onNodesChange={changeNodes}
      onEdgesChange={changeEdges}
      onConnect={(connection) => connect(connection as Link)}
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
        openMenu({ type: 'node', at: { x: event.clientX, y: event.clientY }, nodeId: node.id });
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
      <MiniMap<FlowNode>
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
