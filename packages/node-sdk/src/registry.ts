import type { AnyNodeDefinition } from './define-node.ts';
import type { PortKind } from './media.ts';

export interface NodeRegistry {
  readonly all: readonly AnyNodeDefinition[];
  get(type: string): AnyNodeDefinition | undefined;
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
    all: definitions,
    get: (type) => byId.get(type),
    adapters: (from, to) =>
      definitions.filter(
        (definition) =>
          definition.meta.category === 'adapter' &&
          Object.values(definition.inputs).some((port) => port.accepts.includes(from)) &&
          Object.values(definition.outputs).some((port) => to.includes(port.kind)),
      ),
  };
}
