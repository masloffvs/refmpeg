import { graphRevision, mergeGraphs, type Graph, type MediaKind } from '@remppeg/node-sdk';
import type { ProjectDTO, ProjectEvent, Viewport } from '@remppeg/protocol';
import type { XYPosition } from '@xyflow/react';
import { api, ApiError, uploadFile } from '../lib/api.ts';
import {
  addNode, applyAsset, applyGraph, applyJob, applyStates, forgetAsset, learnCallables, learnModels, loadGraph, setUpload, toGraph,
  useEditor,
} from './editor.ts';
import { notify, reportError, useUi } from './ui.ts';

/** Everything that ties the open project to the server: autosave, live events, runs, uploads. */
interface Session {
  projectId: string;
  viewport: Viewport | null;
  /** The graph of the server that the canvas was last in step with: what edits are made on. */
  base: Graph;
  /** JSON of what the server has, to tell real edits from selection changes. */
  saved: string;
  closed: boolean;
  timer: number;
  /** Saves run one after another, so an older graph can never overwrite a newer one. */
  queue: Promise<unknown>;
}

let session: Session | null = null;
const SAVE_DELAY = 500;

const serialize = (s: Session) =>
  JSON.stringify({ graph: toGraph(useEditor.getState()), viewport: s.viewport });

export async function openSession(projectId: string): Promise<{ project: ProjectDTO; close(): void }> {
  const [project, assets, states, models, accounts, callables, characters] = await Promise.all([
    api.project(projectId),
    api.assets(projectId),
    api.state(projectId),
    api.models(),
    api.keyAccounts(),
    api.callables(),
    api.characters(),
  ]);
  // Before the graph: a node whose type is unknown would be dropped from it.
  learnModels(models);
  learnCallables(callables, projectId, project.graph.nodes.map((node) => node.type));
  useEditor.setState({ accounts, characters });
  const current: Session = {
    projectId,
    viewport: project.viewport,
    base: project.graph,
    saved: '',
    closed: false,
    timer: 0,
    queue: Promise.resolve(),
  };
  loadGraph(project.graph, assets, states);
  current.saved = serialize(current);
  session = current;
  useUi.setState({ saving: 'saved', menu: null, picker: null });

  const unsubscribe = useEditor.subscribe((state, previous) => {
    if (state.nodes !== previous.nodes || state.edges !== previous.edges || state.folders !== previous.folders) {
      scheduleSave(current);
    }
  });
  const disconnect = connectSocket(current);
  const beforeUnload = (event: BeforeUnloadEvent) => {
    if (serialize(current) === current.saved) return;
    void save(current);
    event.preventDefault();
  };
  window.addEventListener('beforeunload', beforeUnload);
  // A character may have been edited in another tab of the browser meanwhile.
  const onFocus = () => {
    void api.characters().then((characters) => {
      if (current.closed || JSON.stringify(characters) === JSON.stringify(useEditor.getState().characters)) return;
      useEditor.setState({ characters });
      void refresh(current);
    }, () => {});
  };
  window.addEventListener('focus', onFocus);

  return {
    project,
    close() {
      void save(current);
      current.closed = true;
      unsubscribe();
      disconnect();
      window.removeEventListener('beforeunload', beforeUnload);
      window.removeEventListener('focus', onFocus);
      if (session === current) session = null;
    },
  };
}

/* ── Autosave ────────────────────────────────────────────────────────────── */

function scheduleSave(s: Session): void {
  clearTimeout(s.timer);
  s.timer = window.setTimeout(() => {
    if (serialize(s) !== s.saved) void save(s);
  }, SAVE_DELAY);
}

export function setViewport(viewport: Viewport): void {
  if (!session) return;
  session.viewport = viewport;
  scheduleSave(session);
}

/** How many times in a row somebody else may save first before the editor gives up. */
const ATTEMPTS = 4;

/** What the server has now, and everything needed to draw it: an agent may have added node types. */
async function fetchRemote(s: Session) {
  const [project, assets, models, callables] = await Promise.all([
    api.project(s.projectId),
    api.assets(s.projectId),
    api.models(),
    api.callables(),
  ]);
  return { graph: project.graph, assets, models, callables };
}

/**
 * Puts somebody else's changes together with `mine` and shows the result. Synchronous on purpose:
 * nothing may be edited between reading the canvas and drawing over it.
 */
function adopt(s: Session, remote: Awaited<ReturnType<typeof fetchRemote>>, mine: Graph): Graph {
  const merged = mergeGraphs(s.base, mine, remote.graph);
  s.base = remote.graph;
  if (s.closed) return merged;
  learnModels(remote.models);
  learnCallables(remote.callables, s.projectId, merged.nodes.map((node) => node.type));
  remote.assets.forEach(applyAsset);
  applyGraph(merged);
  return merged;
}

/** The graph was changed outside this editor: take the change in, keeping what was not saved yet. */
function pull(s: Session): Promise<unknown> {
  const result = s.queue.then(async () => {
    if (s.closed) return;
    try {
      const remote = await fetchRemote(s);
      if (s.closed || graphRevision(remote.graph) === graphRevision(s.base)) return;
      const merged = adopt(s, remote, toGraph(useEditor.getState()));
      // Nothing of one's own on top: what the canvas shows is what the server has.
      if (graphRevision(merged) === graphRevision(remote.graph)) {
        s.saved = serialize(s);
        const states = await api.state(s.projectId);
        if (!s.closed && serialize(s) === s.saved) applyStates(states);
      } else {
        scheduleSave(s);
      }
    } catch (error) {
      reportError(error);
    }
  });
  s.queue = result;
  return result;
}

function save(s: Session): Promise<boolean> {
  clearTimeout(s.timer);
  const result = s.queue.then(async () => {
    let body = serialize(s);
    if (body === s.saved) return true;
    let { graph, viewport } = JSON.parse(body) as { graph: Graph; viewport: Viewport | null };
    useUi.setState({ saving: 'saving' });
    try {
      let states;
      for (let attempt = 1; ; attempt++) {
        try {
          states = await api.saveGraph(s.projectId, graph, viewport, graphRevision(s.base));
          break;
        } catch (error) {
          if (!(error instanceof ApiError) || error.status !== 409 || attempt >= ATTEMPTS) throw error;
          const remote = await fetchRemote(s);
          // A closed editor keeps what it was going to save: the canvas may show another project.
          const merged = adopt(s, remote, s.closed ? graph : toGraph(useEditor.getState()));
          body = s.closed ? JSON.stringify({ graph: merged, viewport }) : serialize(s);
          ({ graph, viewport } = JSON.parse(body) as { graph: Graph; viewport: Viewport | null });
        }
      }
      s.base = graph;
      s.saved = body;
      if (s.closed) return true;
      // Edited again meanwhile: this answer describes a graph that no longer exists.
      if (serialize(s) === body) applyStates(states);
      else scheduleSave(s);
      useUi.setState({ saving: 'saved' });
      return true;
    } catch (error) {
      useUi.setState({ saving: 'failed' });
      reportError(error);
      return false;
    }
  });
  s.queue = result;
  return result;
}

async function refresh(s: Session): Promise<void> {
  if (serialize(s) !== s.saved) return void (await save(s));
  try {
    const states = await api.state(s.projectId);
    if (!s.closed && serialize(s) === s.saved) applyStates(states);
  } catch (error) {
    reportError(error);
  }
}

/* ── Live events ─────────────────────────────────────────────────────────── */

function connectSocket(s: Session): () => void {
  let socket: WebSocket;
  let attempt = 0;
  let retry = 0;
  let alive = true;
  let everOnline = false;

  const open = () => {
    const url = new URL(`/ws?project=${s.projectId}`, location.href);
    url.protocol = url.protocol.replace('http', 'ws');
    socket = new WebSocket(url);
    socket.onopen = () => {
      attempt = 0;
      alive = true;
      useUi.setState({ connection: 'online' });
      // Events sent while the socket was down are gone, so catch up with a snapshot.
      if (everOnline) {
        void pull(s).then(() => refresh(s));
        void api.assets(s.projectId).then((assets) => assets.forEach(applyAsset), () => {});
      }
      everOnline = true;
    };
    socket.onmessage = (message) => {
      alive = true;
      if (message.data !== 'pong') handleEvent(s, JSON.parse(message.data as string) as ProjectEvent);
    };
    socket.onclose = () => {
      if (s.closed) return;
      useUi.setState({ connection: 'offline' });
      retry = window.setTimeout(open, Math.min(10_000, 500 * 2 ** attempt++));
    };
  };
  open();

  const heartbeat = window.setInterval(() => {
    if (socket.readyState !== WebSocket.OPEN) return;
    if (!alive) return socket.close();
    alive = false;
    socket.send('ping');
  }, 20_000);

  return () => {
    clearInterval(heartbeat);
    clearTimeout(retry);
    socket.close();
  };
}

function handleEvent(s: Session, event: ProjectEvent): void {
  if (s.closed) return;
  switch (event.type) {
    case 'job':
      return applyJob(event.job);
    case 'asset':
      applyAsset(event.asset);
      if (event.asset.status === 'ready') void refresh(s);
      if (event.asset.status === 'error') {
        notify(`${event.asset.name}: ${event.asset.error}`, { tone: 'error' });
      }
      return;
    case 'run':
      // The graph may have changed while it was rendering; ask what still applies.
      void refresh(s);
      return;
    case 'graph':
      void pull(s);
  }
}

/* ── Runs ────────────────────────────────────────────────────────────────── */

/** A draft pays no provider: nodes that would are given free stand-ins. */
export async function run(targets: string[] = [], force = false, draft = false): Promise<void> {
  const s = session;
  if (!s || !(await save(s))) return;
  try {
    const result = await api.run(s.projectId, targets, force, draft);
    applyStates(result.nodes);
    if (result.runId) return;
    const issue = result.issues[0];
    if (issue) notify(issue.message, { tone: 'error' });
    else notify('Всё уже посчитано, результат взят из кэша');
  } catch (error) {
    reportError(error);
  }
}

export async function cancel(): Promise<void> {
  if (!session) return;
  try {
    await api.cancel(session.projectId);
  } catch (error) {
    reportError(error);
  }
}

/* ── Media ───────────────────────────────────────────────────────────────── */

const guessKind = (file: File): MediaKind => {
  const kind = file.type.split('/')[0];
  if (file.type === 'image/gif') return 'video';
  return kind === 'audio' || kind === 'image' ? kind : 'video';
};

export async function upload(
  file: File,
  onCreated?: (assetId: string, kind: MediaKind) => void,
): Promise<void> {
  const s = session;
  if (!s) return;
  let id: string | null = null;
  try {
    const { asset, uploadUrl } = await api.createAsset(s.projectId, file.name, file.size);
    id = asset.id;
    applyAsset(asset);
    setUpload(id, 0);
    onCreated?.(id, guessKind(file));
    await uploadFile(uploadUrl, file, (percent) => setUpload(asset.id, percent));
    applyAsset(await api.completeAsset(id));
  } catch (error) {
    reportError(error);
    if (id) await removeAsset(id);
  } finally {
    if (id) setUpload(id, null);
  }
}

/** Drops files on the canvas: each becomes a source node right away, bytes follow. */
export function uploadToCanvas(files: Iterable<File>, position: XYPosition): void {
  [...files].forEach((file, i) => {
    void upload(file, (asset, kind) =>
      addNode(`source.${kind}`, { x: position.x + i * 32, y: position.y + i * 32 }, { asset }),
    );
  });
}

export async function removeAsset(id: string): Promise<void> {
  try {
    await api.deleteAsset(id);
    forgetAsset(id);
    if (session) await refresh(session);
  } catch (error) {
    reportError(error);
  }
}
