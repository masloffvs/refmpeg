/**
 * The editor for agents. A project is a graph of nodes; a component is a project with Input
 * Request and Output Response, called from another one as a single node. Nothing here reads or
 * changes keys, proxies, the license or the disks.
 */
import { McpServer, type CallToolResult } from '@modelcontextprotocol/server';
import {
  cancelRuns, db, listKeyAccounts, listModels, mediaAssets, projects, runs, toAssetDTO, type ProjectRow,
} from '@remppeg/infra';
import { graphRevision, graphSchema, NODE_CATEGORIES, NodeError, type Graph, type NodeCategory } from '@remppeg/node-sdk';
import { CALL_PREFIX, callableDefinition, callableOf, defineStored, registry } from '@remppeg/nodes';
import { MAX_UPLOAD_BYTES, type NodeStates } from '@remppeg/protocol';
import { desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { listCharacters } from '../characters.ts';
import { graphStates, startRun } from '../planner.ts';
import { activeRenders } from '../renders.ts';
import { deleteReview, listReviews, requestReview } from '../reviews.ts';
import {
  announceGraph, completeUpload, createProject, createSuperProject, deleteProject, deleteSuperProject, listSuperProjects,
  moveProjects, Refusal, renameSuperProject, reserveUpload, setProjectRole, superProjectRow, writeGraph,
} from '../store.ts';
import { signAsset, signStates } from '../urls.ts';
import { describeGraph, describeType } from './describe.ts';
import { EditError, editGraph, operationSchema } from './edit.ts';
import { extractComponent } from './extract.ts';

const MAX_WAIT = 240;
const POLL = 500;
const ATTEMPTS = 4;

const INSTRUCTIONS = `remppeg is a node-based video editor: every node is one FFmpeg (or neural network) step, links carry video, audio, image, number, string or character.

Work order: list_projects → get_project → list_node_types / describe_node → edit_project → run_project. Changes show up at once in the editor of whoever has the project open.

Super projects are folders of projects. They only group them in the list: calling a component works across them. set_project_role marks a project as an entry point (where the work of a super project begins) or a final point (what comes out of it). list_renders tells what is rendering now.

Reviews: the person has a page "На оценку" (for review). When a material is ready to be looked at, a draft or a final render, put it there with request_review. Their verdict and comment are in list_reviews.

Components (subprojects): a project with the nodes "project.input" (Input Request) and "project.output" (Output Response) is a function. Add it to another project as a node of type "project:<projectId>". extract_component turns a part of a project into such a component and replaces the part with a call. Set up the doors by hand with set_params on their "fields" param: [{"name","kind"}].

Ports are addressed as "nodeId.port". Folders only group nodes on the canvas and change nothing about rendering.

Characters are actors described once in the character editor (photos and looks), shared by all projects. A "character.actor" node takes one by the id from list_characters; "character.scene" draws them in a scene. Making and editing characters is the person's job.

Files cannot be sent through these tools: upload_file gives a URL to PUT the bytes to, then finish_upload; put the file id into the "asset" param of a source node.

Neural network nodes spend the money of the account in their "account" param. Ask the user before running them. To check how a project is put together, use render_draft: it pays nobody and needs no accounts.`;

/* ── Reading the server ──────────────────────────────────────────────────── */

/** The registry learns the added models and every project that can be called as a node. */
async function learn(): Promise<ProjectRow[]> {
  const [rows, manifests] = await Promise.all([db.select().from(projects).orderBy(desc(projects.updatedAt)), listModels()]);
  for (const manifest of manifests) {
    try {
      registry.add(defineStored(manifest));
    } catch (error) {
      console.warn(`${manifest.type} cannot be a node`, error);
    }
  }
  for (const row of rows) {
    const callable = callableOf(row.id, { name: row.name, graph: row.graphJson });
    if (callable) registry.add(callableDefinition(callable));
  }
  return rows;
}

async function projectRow(id: string): Promise<ProjectRow> {
  const [row] = await db.select().from(projects).where(eq(projects.id, id));
  if (!row) throw new Refusal(`No project ${id}. See list_projects`, 404);
  return row;
}

const componentOf = (row: ProjectRow) => {
  const callable = callableOf(row.id, { name: row.name, graph: row.graphJson });
  return callable && { type: `${CALL_PREFIX}${row.id}`, inputs: callable.inputs, outputs: callable.outputs };
};

/** Projects that have a node calling this one. */
const callersOf = (rows: readonly ProjectRow[], id: string) =>
  rows.filter((row) => row.id !== id && row.graphJson.nodes.some((node) => node.type === `${CALL_PREFIX}${id}`));

/* ── Writing ─────────────────────────────────────────────────────────────── */

/** Applies a change to the newest graph; if a person saved theirs meanwhile, to that one instead. */
async function commit(projectId: string, change: (graph: Graph) => Graph): Promise<{ graph: Graph; states: NodeStates }> {
  for (let attempt = 1; ; attempt++) {
    const row = await projectRow(projectId);
    const parsed = graphSchema.safeParse(change(row.graphJson));
    if (!parsed.success) throw new EditError(z.prettifyError(parsed.error));
    const graph = parsed.data;
    // A graph that cannot be planned (a cycle) must not be stored.
    const states = await graphStates(projectId, graph);
    try {
      await writeGraph(projectId, graph, { base: graphRevision(row.graphJson) });
    } catch (error) {
      if (error instanceof Refusal && error.status === 409 && attempt < ATTEMPTS) continue;
      throw error;
    }
    await announceGraph(projectId);
    return { graph, states: signStates(states) };
  }
}

/* ── Tools ───────────────────────────────────────────────────────────────── */

const json = (value: unknown): CallToolResult => ({ content: [{ type: 'text', text: JSON.stringify(value) }] });

/** An expected refusal is told to the agent in full; anything else stays in the log. */
async function answer(work: () => Promise<unknown>): Promise<CallToolResult> {
  try {
    return json(await work());
  } catch (error) {
    const expected = error instanceof EditError || error instanceof Refusal || error instanceof NodeError;
    if (!expected) console.error('mcp tool failed', error);
    return { ...json({ error: expected ? (error as Error).message : 'Internal server error' }), isError: true };
  }
}

const projectId = z.uuid().describe('Project id from list_projects');
const superProjectId = z.uuid().describe('Super project id from list_super_projects');
const READ = { readOnlyHint: true };

export function buildServer(origin: string): McpServer {
  const server = new McpServer({ name: 'remppeg', version: '0.1.0' }, { instructions: INSTRUCTIONS });

  const view = (graph: Graph, states: NodeStates) => describeGraph(graph, states, origin);

  server.registerTool(
    'list_projects',
    { description: 'All projects, newest first. A project with "component" can be added to another one as a node of that type', inputSchema: z.object({}), annotations: READ },
    () =>
      answer(async () => {
        const rows = await db.select().from(projects).orderBy(desc(projects.updatedAt));
        const names = new Map((await listSuperProjects()).map((folder) => [folder.id, folder.name]));
        return rows.map((row) => {
          const component = componentOf(row);
          return {
            id: row.id,
            name: row.name,
            ...(row.superProjectId ? { superProject: { id: row.superProjectId, name: names.get(row.superProjectId) } } : {}),
            ...(row.role ? { role: row.role } : {}),
            nodes: row.graphJson.nodes.length,
            updatedAt: row.updatedAt.toISOString(),
            ...(component ? { component } : {}),
          };
        });
      }),
  );

  server.registerTool(
    'list_characters',
    { description: 'Characters made in the character editor. Put an id into the "character" param of a "character.actor" node', inputSchema: z.object({}), annotations: READ },
    () =>
      answer(async () =>
        (await listCharacters()).map(({ id, name, description, photos }) => ({
          id,
          name,
          description,
          readyPhotos: photos.filter((photo) => photo.status === 'ready').map((photo) => photo.view),
        }))),
  );

  server.registerTool(
    'get_project',
    { description: 'Nodes of a project with their changed params, links, folders, problems, render status and result links', inputSchema: z.object({ project: projectId }), annotations: READ },
    ({ project }) =>
      answer(async () => {
        const rows = await learn();
        const row = await projectRow(project);
        const states = signStates(await graphStates(project, row.graphJson));
        const component = componentOf(row);
        const calledBy = callersOf(rows, project).map(({ id, name }) => ({ id, name }));
        return {
          id: row.id,
          name: row.name,
          ...(row.superProjectId ? { superProject: { id: row.superProjectId, name: (await superProjectRow(row.superProjectId)).name } } : {}),
          ...(row.role ? { role: row.role } : {}),
          ...(component ? { component } : {}),
          ...(calledBy.length > 0 ? { calledBy } : {}),
          ...view(row.graphJson, states),
        };
      }),
  );

  server.registerTool(
    'create_project',
    { description: 'A new empty project', inputSchema: z.object({ name: z.string().trim().min(1).max(120), superProject: superProjectId.optional() }) },
    ({ name, superProject = null }) => answer(async () => ({ id: (await createProject(name, { superProjectId: superProject })).id, name })),
  );

  server.registerTool(
    'list_super_projects',
    { description: 'Super projects (folders of projects) with what is in each', inputSchema: z.object({}), annotations: READ },
    () =>
      answer(async () => {
        const rows = await db.select({ id: projects.id, name: projects.name, folder: projects.superProjectId, role: projects.role }).from(projects).orderBy(desc(projects.updatedAt));
        const renders = new Map((await activeRenders()).map((render) => [render.projectId, render]));
        return (await listSuperProjects()).map(({ id, name }) => ({
          id,
          name,
          projects: rows.filter((row) => row.folder === id).map((row) => {
            const render = renders.get(row.id);
            return {
              id: row.id,
              name: row.name,
              ...(row.role ? { role: row.role } : {}),
              ...(render ? { rendering: { done: render.done, total: render.total, progress: render.progress, draft: render.draft } } : {}),
            };
          }),
        }));
      }),
  );

  server.registerTool(
    'create_super_project',
    {
      description: 'A new super project, optionally with projects moved into it right away',
      inputSchema: z.object({ name: z.string().trim().min(1).max(120), projects: z.array(projectId).max(500).optional() }),
    },
    ({ name, projects: ids = [] }) =>
      answer(async () => {
        const { id } = await createSuperProject(name);
        try {
          if (ids.length > 0) await moveProjects(ids, id);
        } catch (error) {
          await deleteSuperProject(id);
          throw error;
        }
        return { id, name, projects: ids };
      }),
  );

  server.registerTool(
    'move_projects',
    {
      description: 'Puts projects into a super project, or takes them out with superProject: null',
      inputSchema: z.object({ projects: z.array(projectId).min(1).max(500), superProject: superProjectId.nullable() }),
      annotations: { idempotentHint: true },
    },
    ({ projects: ids, superProject }) =>
      answer(async () => {
        await moveProjects(ids, superProject);
        return { moved: ids, superProject };
      }),
  );

  server.registerTool(
    'rename_super_project',
    { description: 'Renames a super project', inputSchema: z.object({ superProject: superProjectId, name: z.string().trim().min(1).max(120) }), annotations: { idempotentHint: true } },
    ({ superProject, name }) =>
      answer(async () => {
        await renameSuperProject(superProject, name);
        return { id: superProject, name };
      }),
  );

  server.registerTool(
    'delete_super_project',
    { description: 'Deletes a super project. Its projects stay, outside of any super project', inputSchema: z.object({ superProject: superProjectId }) },
    ({ superProject }) =>
      answer(async () => {
        await deleteSuperProject(superProject);
        return { deleted: superProject };
      }),
  );

  server.registerTool(
    'set_project_role',
    {
      description: 'Marks a project as an entry point ("entry": the work of its super project begins here) or a final point ("final": what comes out of it). null takes the mark off',
      inputSchema: z.object({ project: projectId, role: z.enum(['entry', 'final']).nullable() }),
      annotations: { idempotentHint: true },
    },
    ({ project, role }) =>
      answer(async () => {
        await setProjectRole(project, role);
        return { id: project, role };
      }),
  );

  server.registerTool(
    'list_renders',
    { description: 'Projects that are rendering now, with how far they are', inputSchema: z.object({}), annotations: READ },
    () =>
      answer(async () => {
        await learn();
        const names = new Map((await db.select({ id: projects.id, name: projects.name }).from(projects)).map((row) => [row.id, row.name]));
        return (await activeRenders()).map(({ projectId: id, ...render }) => ({ project: { id, name: names.get(id) }, ...render }));
      }),
  );

  /** What of a review an agent needs; the link to the file works from where the agent is. */
  const reviewed = ({ id, projectId: project, projectName, nodeId, title, note, draft, status, comment, artifact, createdAt }: Awaited<ReturnType<typeof listReviews>>[number]) => ({
    id, project: { id: project, name: projectName }, node: nodeId, title, ...(note ? { note } : {}), draft, status,
    ...(comment ? { comment } : {}), ...('url' in artifact ? { url: `${origin}${artifact.url}` } : {}), createdAt,
  });

  server.registerTool(
    'request_review',
    {
      description:
        'Puts the rendered result of a node (video, picture or sound) on the page "На оценку" for the person to look at and judge. Draft or final: render it first. The page keeps a copy, so later renders do not change it. Mark only what is ready to be looked at',
      inputSchema: z.object({
        project: projectId,
        node: z.string().describe('Id of the node whose result is to be judged'),
        output: z.string().optional().describe('One output of the node; all its media outputs by default'),
        title: z.string().trim().min(1).max(200).optional().describe('What the person sees it as'),
        note: z.string().trim().max(2000).optional().describe('What to look at, what changed, what you want to know. In the language of the person'),
      }),
      annotations: { idempotentHint: true },
    },
    ({ project, node, output, title, note }) =>
      answer(async () => {
        await learn();
        return (await requestReview(await projectRow(project), { nodeId: node, output, title, note })).map(reviewed);
      }),
  );

  server.registerTool(
    'list_reviews',
    {
      description: 'What is on the page "На оценку" with the verdicts: "pending" waits, "approved" or "rejected" was judged, maybe with a comment. The url downloads the file and lives 12 hours',
      inputSchema: z.object({
        project: projectId.optional(),
        superProject: superProjectId.optional(),
        status: z.enum(['pending', 'approved', 'rejected']).optional(),
      }),
      annotations: READ,
    },
    ({ project, superProject, status }) =>
      answer(async () =>
        (await listReviews({
          ...(project ? { projectId: project } : {}),
          ...(superProject ? { superProjectId: superProject } : {}),
          ...(status ? { status } : {}),
        })).map(reviewed)),
  );

  server.registerTool(
    'withdraw_review',
    { description: 'Takes off the page a material you put there that still waits, for example one that a newer render replaced', inputSchema: z.object({ review: z.uuid() }) },
    ({ review }) =>
      answer(async () => {
        await deleteReview(review, true);
        return { withdrawn: review };
      }),
  );

  server.registerTool(
    'rename_project',
    { description: 'Renames a project', inputSchema: z.object({ project: projectId, name: z.string().trim().min(1).max(120) }), annotations: { idempotentHint: true } },
    ({ project, name }) =>
      answer(async () => {
        await projectRow(project);
        await db.update(projects).set({ name, updatedAt: new Date() }).where(eq(projects.id, project));
        return { id: project, name };
      }),
  );

  server.registerTool(
    'delete_project',
    {
      description: 'Deletes a project with its uploaded files, for good. Only when the user asked for it',
      inputSchema: z.object({ project: projectId, force: z.boolean().optional().describe('Delete even though other projects call it as a component') }),
      annotations: { destructiveHint: true },
    },
    ({ project, force }) =>
      answer(async () => {
        const rows = await db.select().from(projects);
        await projectRow(project);
        const callers = callersOf(rows, project);
        if (callers.length > 0 && !force) {
          throw new Refusal(`Other projects call it: ${callers.map((row) => `${row.name} (${row.id})`).join(', ')}. Pass force to delete anyway`, 409);
        }
        await deleteProject(project);
        return { deleted: project };
      }),
  );

  server.registerTool(
    'list_node_types',
    {
      description: `Node types as "type: title — description". Categories: ${Object.keys(NODE_CATEGORIES).join(', ')}`,
      inputSchema: z.object({
        category: z.enum(Object.keys(NODE_CATEGORIES) as [NodeCategory, ...NodeCategory[]]).optional(),
        query: z.string().max(100).optional().describe('Words to look for in the type, title and description (titles and descriptions are in Russian)'),
      }),
      annotations: READ,
    },
    ({ category, query }) =>
      answer(async () => {
        await learn();
        const words = (query ?? '').toLowerCase().split(/\s+/).filter(Boolean);
        return registry.all
          .filter((definition) => !category || definition.meta.category === category)
          .filter((definition) => {
            const text = `${definition.id} ${definition.meta.title} ${definition.meta.description}`.toLowerCase();
            return words.every((word) => text.includes(word));
          })
          .map((definition) => `${definition.id}: ${definition.meta.title} — ${definition.meta.description}`);
      }),
  );

  server.registerTool(
    'describe_node',
    { description: 'Inputs, params and outputs of node types. Read it before adding a node you have not used', inputSchema: z.object({ types: z.array(z.string()).min(1).max(20) }), annotations: READ },
    ({ types }) =>
      answer(async () => {
        await learn();
        return types.map((type) => {
          const definition = registry.get(type);
          return definition ? describeType(definition) : { type, error: 'No such node type' };
        });
      }),
  );

  server.registerTool(
    'edit_project',
    {
      description: 'Adds, removes, links, configures, groups and lays out nodes. The operations run in order and are stored all together or not at all. Returns the project as it is now',
      inputSchema: z.object({ project: projectId, operations: z.array(operationSchema).min(1).max(200) }),
    },
    ({ project, operations }) =>
      answer(async () => {
        await learn();
        const { graph, states } = await commit(project, (current) => editGraph(current, operations));
        return view(graph, states);
      }),
  );

  server.registerTool(
    'extract_component',
    {
      description:
        'Moves nodes into a new project (a component) and puts one node calling it in their place. Links that crossed the boundary become its inputs and outputs. Nodes holding an uploaded file have to stay outside',
      inputSchema: z.object({
        project: projectId,
        nodes: z.array(z.string()).min(1).max(500).describe('Ids of the nodes to move'),
        name: z.string().trim().min(1).max(120).describe('Name of the component'),
        inputNames: z.record(z.string(), z.string()).optional().describe('Field names by the port inside that gets the outside link: {"nodeId.input": "clip"}'),
        outputNames: z.record(z.string(), z.string()).optional().describe('Field names by the port inside: {"nodeId.output": "result"}. Also makes outputs that nothing outside reads yet'),
        callId: z.string().regex(/^[A-Za-z0-9_-]{1,32}$/).optional().describe('Id of the node that will call the component'),
      }),
    },
    ({ project, nodes, name, inputNames, outputNames, callId }) =>
      answer(async () => {
        await learn();
        const childId = crypto.randomUUID();
        const extract = (graph: Graph) => extractComponent(graph, { nodes, projectId: childId, inputNames, outputNames, callId });
        // Tried first on what is there now, so that a refusal leaves no empty project behind.
        const parentRow = await projectRow(project);
        const first = extract(parentRow.graphJson);
        // The component lies next to the project it came out of.
        await createProject(name, { graph: first.child, id: childId, superProjectId: parentRow.superProjectId });
        try {
          registry.add(callableDefinition({ projectId: childId, name, inputs: first.inputs, outputs: first.outputs }));
          const { graph, states } = await commit(project, (current) => {
            const again = extract(current);
            // The component is stored already: a person changing the same nodes meanwhile wins.
            if (JSON.stringify(again.child) !== JSON.stringify(first.child)) {
              throw new Refusal('The nodes were changed while they were being extracted. Look at the project again', 409);
            }
            return again.parent;
          });
          return {
            component: { id: childId, type: `${CALL_PREFIX}${childId}`, inputs: first.inputs, outputs: first.outputs },
            project: view(graph, states),
          };
        } catch (error) {
          await deleteProject(childId);
          throw error;
        }
      }),
  );

  const renderInput = {
    project: projectId,
    targets: z.array(z.string()).max(500).optional(),
    force: z.boolean().optional().describe('Render the targets again even if cached: for nodes whose result differs each time'),
    waitSeconds: z.number().min(0).max(MAX_WAIT).optional().describe('60 by default; 0 returns at once'),
  };

  const render = (
    { project, targets = [], force = false, waitSeconds = 60 }: {
      project: string;
      targets?: string[] | undefined;
      force?: boolean | undefined;
      waitSeconds?: number | undefined;
    },
    draft: boolean,
  ) =>
    answer(async () => {
      await learn();
      const row = await projectRow(project);
      const unknown = targets.filter((id) => !row.graphJson.nodes.some((node) => node.id === id));
      if (unknown.length > 0) throw new EditError(`No such nodes: ${unknown.join(', ')}`);
      const result = await startRun(project, row.graphJson, { targets, force, draft });
      let status = 'completed';
      if (result.runId) {
        const until = Date.now() + waitSeconds * 1000;
        for (;;) {
          const [run] = await db.select().from(runs).where(eq(runs.id, result.runId));
          status = run?.status ?? 'canceled';
          if (status !== 'running' || Date.now() >= until) break;
          await Bun.sleep(POLL);
        }
      }
      const states = signStates(await graphStates(project, row.graphJson));
      return {
        status,
        ...(status === 'running' ? { note: 'Still rendering: look again with get_project' } : {}),
        ...(result.issues.length > 0 ? { issues: result.issues } : {}),
        ...view(row.graphJson, states),
      };
    });

  server.registerTool(
    'run_project',
    {
      description:
        'Renders the targets and everything they depend on (all nodes by default), using the cache, and waits. To render single nodes, name them in "targets". Every rendered file comes back in the results of its node with a "url": download it with any HTTP client, the link lives 12 hours. Neural network nodes spend money',
      inputSchema: z.object(renderInput),
    },
    (args) => render(args, false),
  );

  server.registerTool(
    'render_draft',
    {
      description:
        'A free trial render: no provider is paid and no account is needed. A node that would pay gives a stand-in instead (a picture or video marked DRAFT RENDER, speech read by a robot, placeholder text), unless its real result is cached already. Everything else renders as usual. Results made this way are marked "draft"',
      inputSchema: z.object(renderInput),
    },
    (args) => render(args, true),
  );

  server.registerTool(
    'cancel_run',
    { description: 'Stops everything that is rendering in a project', inputSchema: z.object({ project: projectId }), annotations: { idempotentHint: true } },
    ({ project }) =>
      answer(async () => {
        await projectRow(project);
        return { canceled: await cancelRuns({ projectId: project }) };
      }),
  );

  server.registerTool(
    'list_files',
    { description: 'Uploaded files of a project', inputSchema: z.object({ project: projectId }), annotations: READ },
    ({ project }) =>
      answer(async () => {
        await projectRow(project);
        const rows = await db.select().from(mediaAssets).where(eq(mediaAssets.projectId, project)).orderBy(desc(mediaAssets.createdAt));
        return rows.map((row) => {
          const { id, name, status, kind, size, error, artifact } = signAsset(toAssetDTO(row));
          return {
            id, name, status, kind, size,
            ...(error ? { error } : {}),
            ...(artifact && 'info' in artifact ? { info: artifact.info, ...(artifact.url ? { url: `${origin}${artifact.url}` } : {}) } : {}),
          };
        });
      }),
  );

  server.registerTool(
    'upload_file',
    {
      description: 'Step 1 of adding a file to a project: returns a URL to PUT the bytes to (curl -T <file> "<url>"). Then call finish_upload',
      inputSchema: z.object({
        project: projectId,
        name: z.string().trim().min(1).max(255).describe('File name with its extension'),
        size: z.number().int().positive().max(MAX_UPLOAD_BYTES).describe('Size in bytes'),
      }),
    },
    ({ project, name, size }) =>
      answer(async () => {
        await projectRow(project);
        const { row, uploadUrl } = await reserveUpload(project, name, size);
        return { file: row.id, uploadUrl: `${origin}${uploadUrl}` };
      }),
  );

  server.registerTool(
    'finish_upload',
    { description: 'Step 2: the bytes are there, have the file read. Waits until it is ready', inputSchema: z.object({ file: z.uuid() }) },
    ({ file }) =>
      answer(async () => {
        let row = await completeUpload(file);
        for (const until = Date.now() + 60_000; row.status === 'processing' && Date.now() < until; ) {
          await Bun.sleep(POLL);
          const [now] = await db.select().from(mediaAssets).where(eq(mediaAssets.id, file));
          if (!now) throw new Refusal('The file was deleted', 404);
          row = now;
        }
        return { file, status: row.status, kind: row.kind, ...(row.errorMessage ? { error: row.errorMessage } : {}) };
      }),
  );

  server.registerTool(
    'list_accounts',
    { description: 'Accounts that neural network nodes can spend from: id, provider and name. No keys', inputSchema: z.object({}), annotations: READ },
    () =>
      answer(async () =>
        (await listKeyAccounts()).map(({ id, provider, name, keys }) => ({
          id,
          provider,
          name,
          workingKeys: keys.filter((key) => key.state !== 'invalid').length,
        })),
      ),
  );

  return server;
}
