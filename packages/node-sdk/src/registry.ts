import type { AnyNodeDefinition } from './define-node.ts';
import type { PortKind } from './media.ts';

export interface NodeRegistry {
  /** Built-in nodes first, then the added models. */
  readonly all: readonly AnyNodeDefinition[];
  get(type: string): AnyNodeDefinition | undefined;
  /** The definition of one node: the same as `get`, unless its params decide its ports. */
  of(node: { type: string; params?: Readonly<Record<string, unknown>> }): AnyNodeDefinition | undefined;
  /** Adds a model from a catalogue, or replaces it with a newer description. */
  add(definition: AnyNodeDefinition): void;
  /** Adapter nodes that turn `from` into `to`, best offered when a connection is refused. */
  adapters(from: PortKind, to: readonly PortKind[]): AnyNodeDefinition[];
}

export function createRegistry(definitions: readonly AnyNodeDefinition[]): NodeRegistry {
  const byId = new Map<string, AnyNodeDefinition>();
  for (const definition of definitions) {
    if (byId.has(definition.id)) throw new Error(`Duplicate node id "${definition.id}"`);
    byId.set(definition.id, definition);
  }
  return {
    get all() {
      return [...byId.values()];
    },
    get: (type) => byId.get(type),
    of: ({ type, params }) => {
      const base = byId.get(type);
      return base?.shape && params ? base.shape(params) : base;
    },
    add: (definition) => void byId.set(definition.id, definition),
    adapters: (from, to) =>
      definitions.filter(
        (definition) =>
          definition.meta.category === 'adapter' &&
          Object.values(definition.inputs).some((port) => port.accepts.includes(from)) &&
          Object.values(definition.outputs).some((port) => to.includes(port.kind)),
      ),
  };
}
