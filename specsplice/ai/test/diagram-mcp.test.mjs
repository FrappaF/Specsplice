import '../../scripts/source-loader.mjs';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createDiagramMcpServer } from '../diagram-mcp.mjs';
const { createCodeEngine } = await import('../../runtime/nativeHost.ts');
const { lock } = await import('../../runtime/projectStore.ts');

test('combined tool responses retain the preview diagnostics at the byte limit', async () => {
	const { checkpointProposalResult, maxDiagramToolResponseBytes } = await import('../diagramCheckpoint.ts');
	const outcome = { data: { proposalId: 'draft', text: '' }, diagnostics: [{ code: 'warning' }] };
	const proposal = { proposalId: 'draft', status: 'ready', aliases: { '@view': 'view-1' } };
	assert.deepEqual(checkpointProposalResult(outcome, proposal).data.aliases, proposal.aliases);
	outcome.data.text = 'é'.repeat(Math.floor((maxDiagramToolResponseBytes - Buffer.byteLength(JSON.stringify(outcome))) / 2));
	assert.ok(Buffer.byteLength(JSON.stringify(outcome)) <= maxDiagramToolResponseBytes);
	assert.equal(checkpointProposalResult(outcome, proposal), outcome);
});

test('a checkpoint MCP process can connect through an installation alias while a project write is in progress', async t => {
	const directory = await realpath(await mkdtemp(join(tmpdir(), 'specsplice-mcp-')));
	const client = new Client({ name: 'checkpoint-client', version: '1' });
	t.after(async () => { await client.close(); await rm(directory, { recursive: true, force: true }); });
	const root = join(directory, 'project');
	await mkdir(root);
	await writeFile(join(root, 'orders.mjs'), 'export function checkout() {}\n');
	await createCodeEngine().execute(JSON.stringify({ operation: 'import', root, syntaxOnly: true }));
	const { server, sessionId } = await createDiagramMcpServer(root);
	await server.close();

	const installation = join(directory, 'Specsplice #1');
	await symlink(fileURLToPath(new URL('../', import.meta.url)), installation, 'junction');
	const checkpoint = { phase: 'discovery', toolCalls: 0, readBytes: 0 };
	const transport = new StdioClientTransport({
		command: process.execPath, args: [join(installation, 'diagram-mcp.mjs'), root, sessionId, JSON.stringify({ checkpoint, turnId: 'checkpoint-turn' })], stderr: 'pipe'
	});
	await lock(root, () => client.connect(transport));
	const allowed = (await client.listTools()).tools.map(tool => tool.name);
	assert.ok(allowed.includes('specsplice_feature_catalog'));
	assert.ok(!allowed.includes('specsplice_diagram_plan'));
	const inspection = await client.callTool({ name: 'specsplice_project_inspect', arguments: {} });
	assert.deepEqual([inspection.structuredContent.sessionId, inspection.structuredContent.diagnostics], [sessionId, []]);
});
