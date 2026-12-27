import type { XYPosition } from '@xyflow/react';
import { create } from 'zustand';
import type { LooseEnd } from './editor.ts';

export type Panel = 'nodes' | 'media' | 'history';

export interface Snack {
  id: number;
  text: string;
  tone: 'info' | 'error';
  actions: { label: string; run(): void }[];
}

export type Menu =
  | { type: 'add'; at: XYPosition; end: LooseEnd | null }
  | { type: 'node'; at: XYPosition; nodeId: string }
  | { type: 'edge'; at: XYPosition; edgeId: string }
  | { type: 'folder'; at: XYPosition; folderId: string }
  | { type: 'selection'; at: XYPosition };

/** The catalogue of models is open; the chosen one goes to `position`, linked to `end`. */
export interface Picker {
  position: XYPosition;
  end: LooseEnd | null;
}

interface UiState {
  picker: Picker | null;
  /** The Remotion dialog is open; `at` is where an uploaded project goes, if anywhere. */
  remotion: { at: Picker | null } | null;
  panel: Panel | null;
  menu: Menu | null;
  /** The folder whose name is being typed. */
  renaming: string | null;
  snack: Snack | null;
  connection: 'connecting' | 'online' | 'offline';
  saving: 'saved' | 'saving' | 'failed';
}

export const useUi = create<UiState>(() => ({
  picker: null,
  remotion: null,
  panel: null,
  menu: null,
  renaming: null,
  snack: null,
  connection: 'connecting',
  saving: 'saved',
}));

export const togglePanel = (panel: Panel) =>
  useUi.setState((state) => ({ panel: state.panel === panel ? null : panel }));
export const openMenu = (menu: Menu) => useUi.setState({ menu });
export const renaming = (folder: string | null) => useUi.setState({ renaming: folder });
export const openPicker = (picker: Picker) => useUi.setState({ picker });
export const closePicker = () => useUi.setState({ picker: null });
export const closeMenu = () => useUi.setState({ menu: null });
export const openRemotion = (at: Picker | null) => useUi.setState({ remotion: { at } });
export const closeRemotion = () => useUi.setState({ remotion: null });

let snackId = 0;
let snackTimer = 0;
export function notify(text: string, options: Partial<Pick<Snack, 'tone' | 'actions'>> = {}): void {
  const snack: Snack = { id: ++snackId, text, tone: 'info', actions: [], ...options };
  useUi.setState({ snack });
  clearTimeout(snackTimer);
  const delay = snack.actions.length > 0 ? 9000 : 5000;
  snackTimer = window.setTimeout(() => dismissSnack(snack.id), delay);
}
export const dismissSnack = (id: number) =>
  useUi.setState((state) => (state.snack?.id === id ? { snack: null } : state));

export const reportError = (error: unknown) =>
  notify(error instanceof Error ? error.message : String(error), { tone: 'error' });
