import { BaseEdge, EdgeLabelRenderer, getBezierPath, type EdgeProps } from '@xyflow/react';
import { removeEdge, useEditor, type FlowEdge } from '../store/editor.ts';
import { Icon } from '../ui/controls.tsx';
import { KIND } from './kinds.ts';

/** Coloured by what it carries; dots run along it while the target node is consuming the data. */
export function PortEdge(props: EdgeProps<FlowEdge>) {
  const flowing = useEditor((state) => state.states[props.target]?.status === 'processing');
  const [path, x, y] = getBezierPath(props);
  const color = KIND[props.data?.kind ?? 'video'].color;
  return (
    <>
      <BaseEdge
        id={props.id}
        path={path}
        interactionWidth={18}
        style={{ stroke: color, strokeWidth: props.selected ? 3 : 2, opacity: flowing ? 0.3 : props.selected ? 1 : 0.65 }}
      />
      {flowing && <path d={path} fill="none" stroke={color} strokeWidth={4} className="edge-flow" />}
      {props.selected && (
        <EdgeLabelRenderer>
          <button
            type="button"
            aria-label="Удалить связь"
            onClick={() => removeEdge(props.id)}
            style={{ transform: `translate(-50%, -50%) translate(${x}px, ${y}px)` }}
            className="nodrag nopan pointer-events-auto absolute flex size-7 items-center justify-center rounded-full bg-surface-container-highest text-on-surface"
          >
            <Icon name="material-symbols:close-rounded" size={16} />
          </button>
        </EdgeLabelRenderer>
      )}
    </>
  );
}
