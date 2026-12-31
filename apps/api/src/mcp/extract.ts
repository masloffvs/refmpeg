/**
 * Moves a part of a graph into a project of its own and puts a call of it where the part was.
 * Links that crossed the boundary become fields of Input Request and Output Response.
 */
import {
  MAX_FIELDS, sourcePorts, topologicalOrder,
  type Field, type FieldKind, type Folder, type Graph, type GraphEdge, type GraphNode,
} from '@remppeg/node-sdk';
import { CALL_PREFIX, INPUT_TYPE, OUTPUT_TYPE } from '@remppeg/nodes';
import { definitionOf, EditError, edgeId, findNode, leaveFolders, newId, place, portName, sourceEnd } from './edit.ts';

export interface Extraction {
  nodes: readonly string[];
  /** Id of the project the part goes into. */
  projectId: string;
  /** Names for fields, by the port inside: "nodeId.input". */
  inputNames?: Readonly<Record<string, string>> | undefined;
  /** Names for fields, by the port inside: "nodeId.output". Also adds outputs nobody outside reads yet. */
  outputNames?: Readonly<Record<string, string>> | undefined;
  /** Id of the node that calls the new project. */
  callId?: string | undefined;
}

export interface Extracted {
  parent: Graph;
  child: Graph;
  callId: string;
  inputs: Field[];
  outputs: Field[];
}

function fieldName(wanted: string, taken: Set<string>): string {
  const clean = wanted.replace(/[^A-Za-z0-9_]+/g, '_').replace(/^(\d)/, '_$1').slice(0, 29) || 'value';
  let name = clean;
  for (let n = 2; taken.has(name); n++) name = `${clean}_${n}`;
  taken.add(name);
  return name;
}

function kindOf(graph: Graph, source: string, sourceHandle: string): FieldKind {
  const port = sourcePorts(definitionOf(findNode(graph, source))).find((p) => p.handle === sourceHandle);
  if (!port) throw new EditError(`Node "${source}" has a link from a port it does not have`);
  if (port.kind === 'character') {
    throw new EditError(`A character cannot cross the border of a component: extract "${source}" together with the nodes that use it`);
  }
  return port.kind;
}

const link = (source: string, sourceHandle: string, target: string, targetHandle: string): GraphEdge => {
  const ends = { source, sourceHandle, target, targetHandle };
  return { id: edgeId(ends), ...ends };
};

export function extractComponent(graph: Graph, options: Extraction): Extracted {
  const chosen = new Set(options.nodes);
  const members = [...chosen].map((id) => findNode(graph, id));
  if (members.length === 0) throw new EditError('No nodes to extract');
  for (const node of members) {
    if (node.type === INPUT_TYPE || node.type === OUTPUT_TYPE) {
      throw new EditError(`"${node.id}" is an Input Request or Output Response: the component gets its own`);
    }
    // Files belong to the media library of their project, and a component must work without it.
    const holds = Object.entries(definitionOf(node).params).some(
      ([name, param]) => param.control.type === 'asset' && node.params[name],
    );
    if (holds) throw new EditError(`"${node.id}" holds a file of this project. Leave it outside: what it feeds becomes an input of the component`);
  }

  const inside = graph.edges.filter((edge) => chosen.has(edge.source) && chosen.has(edge.target));
  const coming = graph.edges.filter((edge) => !chosen.has(edge.source) && chosen.has(edge.target));
  const going = graph.edges.filter((edge) => chosen.has(edge.source) && !chosen.has(edge.target));

  // One input per thing that comes from outside, however many nodes inside read it.
  const inputNames = options.inputNames ?? {};
  const taken = new Set<string>();
  const inputs = new Map<string, Field & { source: string; sourceHandle: string }>();
  for (const edge of coming) {
    const key = `${edge.source}.${edge.sourceHandle}`;
    if (inputs.has(key)) continue;
    const wanted = inputNames[`${edge.target}.${portName(edge.targetHandle)}`] ?? portName(edge.targetHandle);
    inputs.set(key, { name: fieldName(wanted, taken), kind: kindOf(graph, edge.source, edge.sourceHandle), source: edge.source, sourceHandle: edge.sourceHandle });
  }

  const outputNames = new Map<string, string>();
  for (const [from, name] of Object.entries(options.outputNames ?? {})) {
    const { source, sourceHandle } = sourceEnd(graph, from);
    if (!chosen.has(source)) throw new EditError(`Output "${from}" is not a port of an extracted node`);
    outputNames.set(`${source}.${sourceHandle}`, name);
  }
  const wantedOutputs = new Map<string, { source: string; sourceHandle: string }>();
  for (const edge of going) wantedOutputs.set(`${edge.source}.${edge.sourceHandle}`, edge);
  for (const key of outputNames.keys()) {
    const at = key.indexOf('.');
    wantedOutputs.set(key, { source: key.slice(0, at), sourceHandle: key.slice(at + 1) });
  }
  // What nothing reads, inside or outside, would be lost in the component: it is its result too.
  for (const node of members) {
    if (graph.edges.some((edge) => edge.source === node.id)) continue;
    for (const port of sourcePorts(definitionOf(node))) {
      if (!port.optional) wantedOutputs.set(`${node.id}.${port.handle}`, { source: node.id, sourceHandle: port.handle });
    }
  }
  taken.clear();
  const outputs = new Map(
    [...wantedOutputs].map(([key, { source, sourceHandle }]) => [
      key,
      { name: fieldName(outputNames.get(key) ?? portName(sourceHandle), taken), kind: kindOf(graph, source, sourceHandle), source, sourceHandle },
    ]),
  );
  if (outputs.size === 0) throw new EditError('The part produces nothing that could be an output of a component');
  if (inputs.size > MAX_FIELDS || outputs.size > MAX_FIELDS) {
    throw new EditError(`A component has at most ${MAX_FIELDS} inputs and ${MAX_FIELDS} outputs, this part needs ${inputs.size} and ${outputs.size}`);
  }

  const callId = options.callId ?? newId();
  if (graph.nodes.some((node) => node.id === callId && !chosen.has(callId))) throw new EditError(`A node "${callId}" already exists`);

  const fields = (map: Map<string, Field>) => [...map.values()].map(({ name, kind }) => ({ name, kind }));
  const childInputs = fields(inputs);
  const childOutputs = fields(outputs);

  // The child: the part itself between its two doors.
  let inputId = 'input';
  while (chosen.has(inputId)) inputId = `${inputId}_`;
  let outputId = 'output';
  while (chosen.has(outputId)) outputId = `${outputId}_`;
  const doors: GraphNode[] = [
    ...(childInputs.length > 0 ? [{ id: inputId, type: INPUT_TYPE, position: { x: 0, y: 0 }, params: { fields: childInputs } }] : []),
    { id: outputId, type: OUTPUT_TYPE, position: { x: 0, y: 0 }, params: { fields: childOutputs } },
  ];
  const left = Math.min(...members.map((node) => node.position.x));
  const top = Math.min(...members.map((node) => node.position.y));
  const moved = members.map((node) => ({ ...node, position: { x: node.position.x - left + 360, y: node.position.y - top } }));
  const folders: Folder[] = (graph.folders ?? []).filter((folder) => folder.nodes.every((id) => chosen.has(id)));
  const child = place(
    {
      version: 1,
      ...(folders.length > 0 ? { folders } : {}),
      nodes: [...doors, ...moved],
      edges: [
        ...inside,
        ...coming.map((edge) => link(inputId, `out:${inputs.get(`${edge.source}.${edge.sourceHandle}`)!.name}`, edge.target, edge.targetHandle)),
        ...[...outputs.values()].map((out) => link(out.source, out.sourceHandle, outputId, `in:${out.name}`)),
      ],
    },
    new Set(doors.map((door) => door.id)),
  );

  // The parent: one call where the part was.
  const call: GraphNode = {
    id: callId,
    type: `${CALL_PREFIX}${options.projectId}`,
    position: { x: left, y: top },
    params: {},
  };
  const kept = graph.nodes.filter((node) => !chosen.has(node.id));
  // A number or a string goes into a param of the call, a file into an input.
  const handle = (field: Field) => `${field.kind === 'number' || field.kind === 'string' ? 'param' : 'in'}:${field.name}`;
  const parentFolders = leaveFolders(graph.folders ?? [], chosen);
  const parent: Graph = {
    version: 1,
    ...(parentFolders.length > 0 ? { folders: parentFolders } : {}),
    nodes: [...kept, call],
    edges: [
      ...graph.edges.filter((edge) => !chosen.has(edge.source) && !chosen.has(edge.target)),
      ...[...inputs.values()].map((field) => link(field.source, field.sourceHandle, callId, handle(field))),
      ...going.map((edge) => link(callId, `out:${outputs.get(`${edge.source}.${edge.sourceHandle}`)!.name}`, edge.target, edge.targetHandle)),
    ],
  };
  try {
    topologicalOrder(parent);
  } catch {
    throw new EditError('A path leaves the chosen nodes and comes back, so they cannot become one node. Add the nodes in between to the selection');
  }
  return { parent, child, callId, inputs: childInputs, outputs: childOutputs };
}
