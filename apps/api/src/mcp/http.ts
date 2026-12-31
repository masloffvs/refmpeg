/** MCP over Streamable HTTP at /api/mcp: no sessions, every request stands on its own. */
import { createMcpHandler } from '@modelcontextprotocol/server';
import { buildServer } from './tools.ts';

export async function mcp(request: Request): Promise<Response> {
  const host = request.headers.get('host') ?? 'localhost';
  // Agents send no Origin. A browser does, and a page of another site has no business here.
  const origin = request.headers.get('origin');
  if (origin && (!URL.canParse(origin) || new URL(origin).host !== host)) {
    return Response.json({ error: 'Origin не разрешён' }, { status: 403 });
  }
  // Where the agent reached us, to give back links to files that work from there.
  const base = `${request.headers.get('x-forwarded-proto') ?? 'http'}://${host}`;
  return createMcpHandler(() => buildServer(base), { responseMode: 'json' }).fetch(request);
}
