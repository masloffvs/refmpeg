/** Node types and graphs as an agent reads them: compact, and by the names that edits take. */
import { canonicalJson } from '@remppeg/node-sdk/hash';
import {
  nodeIssues, sourcePorts, targetPorts,
  type AnyNodeDefinition, type Graph, type ParamDef, type TargetPort,
} from '@remppeg/node-sdk';
import { registry } from '@remppeg/nodes';
import type { NodeStates } from '@remppeg/protocol';
import { portName } from './edit.ts';

const OPTIONS_SHOWN = 80;

function describeParam(name: string, param: ParamDef) {
  const control = param.control;
  return {
    name,
    label: param.label,
    type: control.type,
    default: param.default,
    ...(param.description ? { description: param.description } : {}),
    ...(param.connectable ? { connectable: param.connectable } : {}),
    ...(control.type === 'number' ? { min: control.min, max: control.max, unit: control.unit } : {}),
    ...(control.type === 'timecode' ? { min: control.min, max: control.max, unit: 'seconds' } : {}),
    ...(control.type === 'select'
      ? {
          options: control.options.slice(0, OPTIONS_SHOWN).map((option) => option.value),
          ...(control.options.length > OPTIONS_SHOWN ? { moreOptions: control.options.length - OPTIONS_SHOWN } : {}),
        }
      : {}),
    ...(control.type === 'asset' ? { accept: control.accept, value: 'id of a file from list_files' } : {}),
    ...(control.type === 'character' ? { value: 'character id from list_characters' } : {}),
    ...(control.type === 'account'
      ? { provider: control.provider, optional: control.optional ?? false, value: 'account id from list_accounts' }
      : {}),
    ...(control.type === 'point' ? { value: '{ "x": 0-100, "y": 0-100 } in percent of the frame' } : {}),
    ...(control.type === 'scene' ? { value: `array of { "x", "y" } from -1 to 1 for: ${control.sources.join(', ')}` } : {}),
    ...(control.type === 'equalizer'
      ? {
          value: `array of ${control.frequencies.length} gains in dB, from -${control.limit} to ${control.limit}, for the bands at ${control.frequencies.join(', ')} Hz`,
          presets: Object.fromEntries(control.presets.map((preset) => [preset.label, preset.gains])),
        }
      : {}),
    ...(control.type === 'fields' ? { value: 'array of { "name", "kind": video|audio|image|number|string }' } : {}),
  };
}

/** A list of like ports is one entry, not twenty six. */
function describeInputs(ports: readonly TargetPort[]) {
  const groups = new Map<string, TargetPort[]>();
  for (const port of ports.filter((p) => p.source === 'input')) {
    const key = port.sequence ? `list:${port.sequence}` : port.handle;
    groups.set(key, [...(groups.get(key) ?? []), port]);
  }
  return [...groups.values()].map((group) => {
    const [first] = group as [TargetPort, ...TargetPort[]];
    const required = group.filter((port) => !port.optional).length;
    return group.length === 1
      ? { name: first.name, label: first.label, accepts: first.accepts, required: required === 1 }
      : { names: group.map((port) => port.name), label: first.label, accepts: first.accepts, requiredCount: required };
  });
}

export function describeType(definition: AnyNodeDefinition) {
  return {
    type: definition.id,
    title: definition.meta.title,
    category: definition.meta.category,
    description: definition.meta.description,
    inputs: describeInputs(targetPorts(definition)),
    params: Object.entries(definition.params).map(([name, param]) => describeParam(name, param)),
    outputs: sourcePorts(definition).map(({ name, kind, label }) => ({ name, kind, label })),
  };
}

export function describeGraph(graph: Graph, states: NodeStates, origin: string) {
  return {
    nodes: graph.nodes.map((node) => {
      const definition = registry.of(node);
      const state = states[node.id];
      const changed = Object.fromEntries(
        Object.entries(node.params).filter(
          ([name, value]) => canonicalJson(value) !== canonicalJson(definition?.defaults[name]),
        ),
      );
      const inputs = Object.fromEntries(
        graph.edges
          .filter((edge) => edge.target === node.id)
          .map((edge) => [portName(edge.targetHandle), `${edge.source}.${portName(edge.sourceHandle)}`]),
      );
      const issues = nodeIssues(registry, graph, node).map((issue) => issue.message);
      const results = Object.fromEntries(
        Object.entries(state?.outputs ?? {}).map(([name, artifact]) => [
          name,
          artifact.kind === 'character'
            ? { kind: artifact.kind, id: artifact.characterId, name: artifact.name }
            : 'value' in artifact
            ? artifact.value
            : { kind: artifact.kind, ...(artifact.url ? { url: `${origin}${artifact.url}` } : {}), ...('info' in artifact ? { info: artifact.info } : {}) },
        ]),
      );
      return {
        id: node.id,
        type: node.type,
        title: definition?.meta.title ?? 'unknown node type',
        position: node.position,
        params: changed,
        inputs,
        status: state?.status ?? 'idle',
        ...(state?.draft ? { draft: true } : {}),
        ...(state?.error ? { error: state.error } : {}),
        ...(issues.length > 0 ? { issues } : {}),
        ...(Object.keys(results).length > 0 ? { results } : {}),
      };
    }),
    ...(graph.folders?.length ? { folders: graph.folders.map(({ id, name, nodes }) => ({ id, name, nodes })) } : {}),
  };
}
