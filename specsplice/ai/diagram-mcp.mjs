import '../scripts/source-loader.mjs';
import { randomUUID } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
const { active } = await import('../runtime/projectStore.ts');
const { projectMetadataPath } = await import('../runtime/projectPaths.ts');
const { executeDiagramExploration } = await import('./diagramSession.ts');
const { checkpointToolAllowed, diagramCheckpointInstruction, specializedDiagramCheckpointInstruction } = await import('./diagramCheckpoint.ts');
const { diagramAuditToolDefinitions, diagramToolDefinitions, diagramSessionInstruction } = await import('../../src/vs/workbench/contrib/specsplice/common/diagramTools.ts');

/** One stdio process is pinned to one project; no project switching, model token or global config. */
export async function createDiagramMcpServer(root, sessionId, options = {}) {
	root = await realpath(root);
	const pointer = await active(root);
	if (!pointer) { throw new Error('Import this project in Specsplice before starting its MCP server.'); }
	const snapshot = await projectMetadataPath(root, 'imports', pointer);
	const { checkpoint, turnId, ...openOptions } = options;
	// A provider starts a new MCP process for each checkpoint. The first tool call
	// refreshes the source and journal under the project lock.
	const opened = await executeDiagramExploration(snapshot, sessionId && !Object.keys(openOptions).length
		? { action: 'status', sessionId }
		: { ...(sessionId ? {} : { workflow: 'project', featureWorkflow: true }), ...openOptions, action: 'open', sessionId });
	sessionId = opened.sessionId;
	const instance = randomUUID();
	const instruction = specializedDiagramCheckpointInstruction(checkpoint?.phase) ?? (checkpoint ? `${diagramSessionInstruction}\n\n${diagramCheckpointInstruction}` : diagramSessionInstruction);
	const server = new Server({ name: 'specsplice-diagrams', version: '2.0.0' }, { capabilities: { tools: {} }, instructions: instruction });
	const tools = checkpoint ? [...diagramToolDefinitions, ...diagramAuditToolDefinitions].filter(tool => checkpointToolAllowed(checkpoint, tool.name)) : diagramToolDefinitions;
	server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: tools.map(tool => ({ name: tool.name, description: tool.description, inputSchema: tool.inputSchema, annotations: { readOnlyHint: tool.readOnly, destructiveHint: false, idempotentHint: tool.readOnly, openWorldHint: false } })) }));
	server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
		const result = await executeDiagramExploration(snapshot, { action: 'tool', sessionId, tool: request.params.name, arguments: request.params.arguments ?? {}, callId: `${instance}:${extra.requestId}`, ...(checkpoint ? { checkpoint, turnId } : {}) }, extra.signal);
		return { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result, isError: result.diagnostics.length > 0 };
	});
	return { server, sessionId };
}

if (import.meta.main) {
	const [root, sessionId, scope] = process.argv.slice(2);
	if (!root) { throw new Error('Usage: node specsplice/ai/diagram-mcp.mjs PROJECT_ROOT [SESSION_ID]'); }
	const { server } = await createDiagramMcpServer(root, sessionId, scope ? JSON.parse(scope) : {});
	const shutdown = () => { void server.close(); };
	process.once('SIGTERM', shutdown); process.once('SIGINT', shutdown);
	server.onclose = () => { process.removeListener('SIGTERM', shutdown); process.removeListener('SIGINT', shutdown); };
	await server.connect(new StdioServerTransport());
}
