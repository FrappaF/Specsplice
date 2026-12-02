import '../../scripts/source-loader.mjs';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { type AddressInfo } from 'node:net';
import { access, appendFile, mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
const { createCodeEngine } = await import('../../runtime/nativeHost.ts');
const { runDiagramChat } = await import('../diagramChat.ts');
const { runProcess } = await import('../process.ts');

/** Real CLI and real MCP transport; the model endpoint is a local deterministic SSE fixture. */
test('installed Codex calls the Specsplice server and streams its response before exiting', { skip: !process.env.SPECSPLICE_CODEX_TEST_EXECUTABLE }, async t => {
	const directory = await mkdtemp(join(tmpdir(), 'specsplice-codex-transport-'));
	const root = join(directory, 'project'), codexHome = join(directory, 'provider');
	await mkdir(root); await mkdir(codexHome); await writeFile(join(root, 'todo.py'), 'def list_todos():\n    return []\n');
	const projectInstruction = 'Project convention marker for the local transport test.';
	await writeFile(join(root, 'AGENTS.md'), projectInstruction);
	let receivedProjectInstruction = false, profileServerAdvertised = false;
	let requests = 0, toolAdvertised = false, finished = false, streamedBeforeExit = false, authenticationUsed = false;
	const server = createServer(async (request, response) => {
		let body = ''; for await (const chunk of request) { body += chunk; }
		if (request.method !== 'POST') { response.writeHead(404); response.end(); return; }
		authenticationUsed ||= !!request.headers.authorization;
		receivedProjectInstruction ||= body.includes(projectInstruction);
		const data: { tools?: { name?: string; tools?: { name: string }[] }[] } = JSON.parse(body);
		profileServerAdvertised ||= !!data.tools?.some(tool => tool.name?.startsWith('mcp__specsplice') && !tool.name.startsWith('mcp__specsplice_diagrams_2'));
		const namespace = data.tools?.find(tool => tool.name === 'mcp__specsplice_diagrams_2');
		const tool = namespace?.tools?.find(tool => tool.name === 'specsplice_project_inspect')?.name ?? data.tools?.find(tool => tool.name?.includes('specsplice_project_inspect'))?.name;
		toolAdvertised ||= !!tool; requests++;
		const item = requests === 1 && tool ? { id: 'fc_1', type: 'function_call', call_id: 'call_fixture', name: tool, ...(namespace ? { namespace: namespace.name } : {}), arguments: '{}' } : { id: 'msg_1', type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'Local fixture response complete.' }] };
		response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
		const event = (type: string, fields: object) => response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`);
		event('response.created', { response: { id: 'resp_' + requests, object: 'response', status: 'in_progress', model: 'specsplice-fixture', output: [] } });
		event('response.output_item.added', { output_index: 0, item }); event('response.output_item.done', { output_index: 0, item });
		event('response.completed', { response: { id: 'resp_' + requests, object: 'response', status: 'completed', model: 'specsplice-fixture', output: [item], usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 } } }); response.end();
	});
	await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
	t.after(async () => { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); await rm(directory, { recursive: true, force: true }); });
	await writeFile(join(codexHome, 'config.toml'), `cli_auth_credentials_store = "file"\nmodel_provider = "specsplice_fixture"\nmodel = "specsplice-fixture"\n[model_providers.specsplice_fixture]\nname = "Specsplice Local Fixture"\nbase_url = "http://127.0.0.1:${(server.address() as AddressInfo).port}/v1"\nwire_api = "responses"\nrequires_openai_auth = false\n`);
	const engine = createCodeEngine();
	const call = async (request: object) => JSON.parse(await engine.execute(JSON.stringify(request)));
	const context = await call({ operation: 'import', root, syntaxOnly: true });
	const opened = await call({ operation: 'exploration', snapshot: context.snapshot, request: JSON.stringify({ action: 'open', workflow: 'project' }) });
	// A working profile server already owns the default Specsplice name. The first fallback is configured too.
	const marker = join(directory, 'profile-server-started');
	const preload = join(directory, 'profile-server.cjs');
	await writeFile(preload, `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'started')`);
	await appendFile(join(codexHome, 'config.toml'), `[mcp_servers.specsplice]\ncommand = ${JSON.stringify(process.execPath)}\nargs = ${JSON.stringify(['--require', preload, ...opened.data.mcp.args])}\nrequired = true\n[mcp_servers.specsplice_diagrams]\ncommand = ${JSON.stringify(process.execPath)}\nenabled = false\n`);
	const config = { version: 1, provider: 'codex', connection: 'cli', executable: process.env.SPECSPLICE_CODEX_TEST_EXECUTABLE!, model: 'specsplice-fixture', timeoutMs: 30000, maxContextBytes: 262144, maxCalls: 1 };
	const result = await runDiagramChat(root, config, [{ role: 'user', text: 'Inspect the project once using Specsplice, then report success.' }], opened.data.mcp, undefined, (executable, args, cwd, options) => {
		const env: NodeJS.ProcessEnv = { ...options?.env, CODEX_HOME: codexHome };
		for (const name of ['OPENAI_API_KEY', 'CODEX_API_KEY', 'OPENAI_BASE_URL']) { delete env[name]; }
		return runProcess(executable, args, cwd, { ...options, env });
	}, undefined, event => { if (event.kind === 'message') { streamedBeforeExit = !finished; } });
	finished = true;
	const status = await call({ operation: 'exploration', snapshot: context.snapshot, request: JSON.stringify({ action: 'status', sessionId: opened.sessionId }) });
	await assert.rejects(access(marker), { code: 'ENOENT' });
	assert.equal(profileServerAdvertised, false);
	assert.equal(receivedProjectInstruction, false, 'Diagram turns receive project data only through their scoped MCP calls');
	assert.deepEqual([toolAdvertised, requests, status.data.usage.toolCalls, streamedBeforeExit, authenticationUsed, result.text], [true, 2, 1, true, false, 'Local fixture response complete.']);
});
