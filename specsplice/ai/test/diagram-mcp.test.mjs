import '../../scripts/source-loader.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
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

for (const termination of ['EOF', 'SIGTERM']) {
	test(`MCP ${termination} cancels tools waiting for a project lock and drains queued requests`, { timeout: 10000, skip: termination === 'SIGTERM' && process.platform === 'win32' }, async t => {
		const root = await realpath(await mkdtemp(join(tmpdir(), 'specsplice-mcp-shutdown-')));
		let child, exited;
		t.after(async () => {
			if (child && child.exitCode === null && child.signalCode === null) { child.kill('SIGKILL'); }
			await exited;
			await rm(root, { recursive: true, force: true });
		});
		await writeFile(join(root, 'orders.mjs'), 'export function checkout() {}\n');
		const engine = createCodeEngine();
		const context = JSON.parse(await engine.execute(JSON.stringify({ operation: 'import', root, syntaxOnly: true })));
		const { server, sessionId } = await createDiagramMcpServer(root);
		await server.close();
		const checkpoint = { phase: 'discovery', toolCalls: 0, readBytes: 0 };
		child = spawn(process.execPath, [fileURLToPath(new URL('../diagram-mcp.mjs', import.meta.url)), root, sessionId, JSON.stringify({ checkpoint, turnId: 'shutdown-turn' })], { stdio: ['pipe', 'pipe', 'pipe'] });
		let stderr = '';
		child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
		exited = once(child, 'close');
		const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
		const send = (id, method, params) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
		const receive = async () => {
			const line = await lines.next();
			assert.ok(!line.done, stderr);
			return JSON.parse(line.value);
		};
		await lock(root, async () => {
			send(0, 'initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'shutdown-client', version: '1' } });
			assert.equal((await receive()).id, 0);
			send(undefined, 'notifications/initialized');
			send(1, 'tools/call', { name: 'specsplice_project_inspect', arguments: {} });
			send(2, 'tools/call', { name: 'specsplice_project_inspect', arguments: {} });
			// A ping is answered while the two tool requests wait for our lock.
			send(3, 'ping');
			assert.equal((await receive()).id, 3);
			if (termination === 'EOF') { child.stdin.end(); } else { child.kill('SIGTERM'); }
			assert.deepEqual(await once(child, 'close', { signal: AbortSignal.timeout(3000) }), [0, null], stderr);
			assert.ok((await stat(join(root, '.ordito', 'code-project.lock'))).isDirectory(), 'shutdown must not release another process’s lock');
		});
		const status = JSON.parse(await engine.execute(JSON.stringify({ operation: 'exploration', snapshot: context.snapshot, request: JSON.stringify({ action: 'status', sessionId }) })));
		assert.deepEqual([status.data.usage.toolCalls, status.data.toolActivity], [0, []]);
	});
}
