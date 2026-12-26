import {
  defineNode, Param, Port, type AnyNodeDefinition, type MediaFile, type ParamDef, type PortDef,
} from '@remppeg/node-sdk';
import type { RemotionManifest } from './manifest.ts';

const SIZE_PARAMS = {
  width: Param.optionalNumber({ label: 'Width', min: 16, max: 7680, integer: true, connectable: true }),
  height: Param.optionalNumber({ label: 'Height', min: 16, max: 7680, integer: true, connectable: true }),
  fps: Param.optionalNumber({ label: 'FPS', min: 1, max: 120, connectable: true }),
  duration: Param.optionalNumber({ label: 'Duration, s', min: 0.1, max: 3600, connectable: true }),
};

function toParam(label: string, field: RemotionManifest['inputs'][string]): ParamDef | null {
  switch (field.type) {
    case 'string':
      return Param.text({ label, default: field.default, multiline: field.multiline, maxLength: 20_000, connectable: true });
    case 'number':
      return Param.number({
        label, default: field.default, min: field.min, max: field.max, step: field.step, connectable: true,
      });
    case 'boolean':
      return Param.boolean({ label, default: field.default });
    case 'color':
      return Param.color({ label, default: field.default });
    case 'select':
      return Param.select({
        label,
        default: field.default ?? field.options[0]!,
        options: field.options.map((value) => ({ value, label: value })),
      });
    default:
      return null;
  }
}

/** Turns an uploaded Remotion project into a node like any other. */
export function defineRemotion(manifest: RemotionManifest): AnyNodeDefinition {
  const inputs: Record<string, PortDef> = {};
  const params: Record<string, ParamDef> = {};
  for (const name of manifest.order.inputs) {
    const field = manifest.inputs[name]!;
    const label = field.label ?? name;
    if (field.type === 'video' || field.type === 'audio' || field.type === 'image') {
      inputs[name] = Port[field.type]({ label, optional: !field.required });
    } else {
      params[name] = toParam(label, field)!;
    }
  }
  const outputs: Record<string, PortDef> = {};
  for (const name of manifest.order.outputs) {
    const field = manifest.outputs[name]!;
    const label = field.label ?? name;
    outputs[name] = Port[field.type]({ label: field.transparent ? `${label} (alpha)` : label });
  }

  return defineNode({
    id: manifest.type,
    // Another archive is another result.
    version: Number.parseInt(manifest.archive.slice(0, 12), 16),
    meta: {
      title: manifest.title,
      category: 'remotion',
      icon: 'material-symbols:animation-rounded',
      description: [`Remotion · ${manifest.name}`, manifest.description].filter(Boolean).join('\n'),
    },
    inputs,
    outputs,
    params: { ...params, ...SIZE_PARAMS } as Record<string, ParamDef>,
    async processing({ inputs, params, ctx }) {
      const media = Object.fromEntries(
        Object.entries(inputs as Record<string, MediaFile | undefined>).filter((entry): entry is [string, MediaFile] => !!entry[1]),
      );
      const { width, height, fps, duration, ...values } = params as Record<string, unknown> & {
        width: number | null; height: number | null; fps: number | null; duration: number | null;
      };
      // Empty fields are taken from the input the project follows; what stays empty, from the composition.
      const follow = manifest.size.from === undefined ? undefined : media[manifest.size.from];
      const clip = follow?.kind === 'video' ? follow.info : undefined;
      return ctx.renderProject({
        archive: manifest.archive,
        outputs: Object.entries(manifest.outputs).map(([name, field]) => ({
          name,
          composition: field.composition ?? manifest.composition,
          type: field.type,
          transparent: field.transparent,
          frame: field.frame,
        })),
        // Every media input is named, so that an unconnected one is null and not the sample of the project.
        props: {
          ...Object.fromEntries(Object.keys(inputs).concat(Object.keys(manifest.inputs)).map((name) => [name, null])),
          ...values,
        },
        media,
        size: {
          width: width ?? follow?.info.width ?? null,
          height: height ?? follow?.info.height ?? null,
          fps: fps ?? clip?.fps ?? null,
          duration: duration ?? clip?.duration ?? null,
        },
      });
    },
  });
}
