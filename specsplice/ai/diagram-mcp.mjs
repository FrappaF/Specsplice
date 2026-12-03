import '../scripts/source-loader.mjs';
import { randomUUID } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
const { active } = await import('../runtime/projectStore.ts');
const { projectMetadataPath } = await import('../runtime/projectPaths.ts');
const { executeDiagramExploration } = await import('./diagramSession.ts');
const { completeDraftInstruction, checkpointToolAllowed, diagramCheckpointInstruction, checkpointProposalResult, specializedDiagramCheckpointInstruction } = await import('./diagramCheckpoint.ts');
const { diagramAuditToolDefinitions, diagramToolDefinitions, diagramSessionInstruction } = await import('../../src/vs/workbench/contrib/specsplice/common/diagramTools.ts');

/** Each substep uses the same durable, budgeted service and checkpoint as its standalone tool. */
async function proposeAndComplete(run, args) {
	const draft = await run('specsplice_model_propose', args);
	if (draft.diagnostics.length || draft.data.status !== 'ready' || draft.data.diagnostics?.length) { return draft; }

	const { proposalId, status, aliases } = draft.data;
	const preview = await run('specsplice_view_preview', { proposalId }, ':auto-preview');
	const views = preview.data.views ?? [];
	let outcome = preview;
	if (!preview.diagnostics.length && !preview.data.diagnostics?.length && views.length && views.every(view => view.readiness.reviewable && !view.readiness.diagnostics.length && !view.quality.length)) {
		outcome = await run('specsplice_task_update', { id: args.taskId, proposalId }, ':auto-ready', { indexRevision: preview.indexRevision, semanticRevision: preview.semanticRevision, views: views.map(entry => entry.view) });
	}
	return checkpointProposalResult(outcome, { proposalId, status, aliases });
}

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
	const diagramTask = checkpoint?.phase === 'diagrams' && checkpoint.nextTaskId;
	const server = new Server({ name: 'specsplice-diagrams', version: '2.0.0' }, { capabilities: { tools: {} }, instructions: diagramTask ? instruction + '\n' + completeDraftInstruction : instruction });
	const definitions = checkpoint ? [...diagramToolDefinitions, ...diagramAuditToolDefinitions].filter(tool => checkpointToolAllowed(checkpoint, tool.name)) : diagramToolDefinitions;
	const tools = definitions.map(tool => {
		let { inputSchema, description } = tool;
		if (diagramTask && tool.name === 'specsplice_model_propose') {
			inputSchema = { ...inputSchema, properties: { ...inputSchema.properties, completeIfClean: { type: 'boolean', description: 'Also preview and mark the active task ready when all checks pass.' } } };
			description = completeDraftInstruction + ' ' + description;
		}
		return { name: tool.name, description, inputSchema, annotations: { readOnlyHint: tool.readOnly, destructiveHint: false, idempotentHint: tool.readOnly, openWorldHint: false } };
	});
	server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools }));
	const closing = new AbortController();
	const activeRequests = new Set();
	const handleTool = async (request, extra) => {
		const signal = AbortSignal.any([closing.signal, extra.signal]);
		const run = (tool, args, suffix = '', cleanPreview) => {
			signal.throwIfAborted();
			return executeDiagramExploration(snapshot, { action: 'tool', sessionId, tool, arguments: args, callId: `${instance}:${extra.requestId}${suffix}`, ...(checkpoint ? { checkpoint, turnId } : {}) }, signal, cleanPreview);
		};
		const name = request.params.name, args = request.params.arguments ?? {};
		let result;
		if (diagramTask && name === 'specsplice_model_propose' && typeof args.completeIfClean === 'boolean') {
			const { completeIfClean, ...proposal } = args;
			result = completeIfClean && proposal.taskId === diagramTask ? await proposeAndComplete(run, proposal) : await run(name, proposal);
		} else {
			result = await run(name, args);
		}
		return { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result, isError: result.diagnostics.length > 0 };
	};
	server.setRequestHandler(CallToolRequestSchema, (request, extra) => {
		const pending = handleTool(request, extra);
		activeRequests.add(pending);
		const settled = () => activeRequests.delete(pending);
		void pending.then(settled, settled);
		return pending;
	});
	async function shutdown() {
		closing.abort();
		try { await server.close(); }
		finally { await Promise.allSettled([...activeRequests]); }
	}
	return { server, sessionId, shutdown };
}

if (import.meta.main) {
	const [root, sessionId, scope] = process.argv.slice(2);
	if (!root) { throw new Error('Usage: node specsplice/ai/diagram-mcp.mjs PROJECT_ROOT [SESSION_ID]'); }
	const { server, shutdown } = await createDiagramMcpServer(root, sessionId, scope ? JSON.parse(scope) : {});
	let stopping = false;
	const stop = async () => {
		if (stopping) { return; }
		stopping = true;
		try { await shutdown(); }
		catch { process.exitCode = 1; console.error('The Specsplice project tools could not shut down cleanly.'); }
		finally {
			process.removeListener('SIGTERM', stop); process.removeListener('SIGINT', stop);
			process.stdin.removeListener('end', stop); process.stdin.removeListener('close', stop);
		}
	};
	process.on('SIGTERM', stop); process.on('SIGINT', stop);
	// Providers can exit normally without signalling their stdio child. EOF must
	// still cancel active requests and let their project locks release before exit.
	process.stdin.once('end', stop); process.stdin.once('close', stop);
	server.onclose = () => { void stop(); };
	await server.connect(new StdioServerTransport());
	if (process.stdin.readableEnded || process.stdin.destroyed) { await stop(); }
}
