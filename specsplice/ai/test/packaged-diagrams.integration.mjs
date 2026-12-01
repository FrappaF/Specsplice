import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

test('packaged MCP generates feature diagrams in order and reuses staged identities', { timeout: 30000 }, async t => {
	const { engine } = await import('../../../out/vs/workbench/contrib/specsplice/node/specspliceCodeEngine.js');
	const root = await mkdtemp(join(tmpdir(), 'specsplice packaged diagrams '));
	const client = new Client({ name: 'specsplice-packaged-test', version: '1' });
	t.after(async () => { await client.close(); await rm(root, { recursive: true, force: true }); });
	const source = [
		"import { createServer } from 'node:http';",
		'export const orders = new Map();',
		"export function checkout(total) { if (total <= 0) { return false; } orders.set('current', { total }); return true; }",
		"export function refund(total) { return total > 0 && orders.has('current'); }",
		'export function createOrderController() { return { checkout, refund }; }',
		"export function createOrderServer() { const controller = createOrderController(); return createServer((request, response) => response.end(String(request.method === 'POST' ? controller.checkout(1) : controller.refund(1)))); }",
		''
	].join('\n');
	await writeFile(join(root, 'checkout.mjs'), source);
	const call = async request => JSON.parse(await engine.execute(JSON.stringify(request)));
	const context = await call({ operation: 'import', root, syntaxOnly: true });
	const publishedModel = await readFile(context.model, 'utf8');
	const opened = await call({ operation: 'exploration', snapshot: context.snapshot, request: JSON.stringify({ action: 'open', workflow: 'project', featureWorkflow: true }) });
	const { mcp } = opened.data;
	await access(mcp.args[0]);
	const transport = new StdioClientTransport({ command: mcp.command, args: mcp.args, stderr: 'pipe' });
	let stderr = '';
	transport.stderr?.on('data', chunk => { stderr += chunk; });
	try { await client.connect(transport); } catch (error) { throw new Error(`Packaged MCP startup failed: ${stderr}`, { cause: error }); }
	assert.ok((await client.listTools()).tools.some(tool => tool.name === 'specsplice_feature_catalog'));
	const tool = async (name, args) => {
		const response = await client.callTool({ name, arguments: args });
		assert.deepEqual(response.structuredContent.diagnostics, []);
		return response.structuredContent;
	};
	const inventory = await tool('specsplice_project_inspect', {});
	const file = inventory.data.files.items.find(file => file.path === 'checkout.mjs');
	const read = await tool('specsplice_source_read', { file: file.path, revision: file.revision });
	assert.equal(read.data.text, source);
	const evidenceId = read.data.evidence.id;
	await tool('specsplice_feature_catalog', { features: [
		{ id: 'checkout', name: 'Checkout', description: 'Place an order', evidenceIds: [evidenceId], dependsOn: [] },
		{ id: 'refund', name: 'Refund', description: 'Refund an order', evidenceIds: [evidenceId], dependsOn: ['checkout'] }
	] });
	await tool('specsplice_diagram_plan', { items: [], gaps: ['The feature views cover this small codebase.'] });
	const planFor = (featureId, name) => ({ featureId, items: [{ id: `${featureId}-structure`, featureId, name: `${name} Structure`, viewKind: 'structure', intent: `${name} responsibility`, rationale: `Understand the ${featureId} entrypoint`, dependsOn: [] }] });
	const outOfOrder = await client.callTool({ name: 'specsplice_diagram_plan', arguments: planFor('refund', 'Refund') });
	assert.equal(outOfOrder.isError, true);
	let storeId;
	let controllerId;
	let dependencyId;
	for (const [featureId, name] of [['checkout', 'Checkout'], ['refund', 'Refund']]) {
		const plan = planFor(featureId, name), { id: taskId, intent } = plan.items[0];
		await tool('specsplice_diagram_plan', plan);
		await tool('specsplice_task_update', { id: taskId, intent, status: 'running', gaps: [] });
		const lookup = await tool('specsplice_model_query', { collection: 'elements', match: { name: 'Orders', kind: 'resource' } });
		assert.equal(lookup.data.status, storeId ? 'matched' : 'none');
		if (storeId) { assert.equal(lookup.data.candidates[0].id, storeId); }
		const proposalId = randomUUID();
		const proposal = await tool('specsplice_model_propose', {
			proposalId, taskId, baseSemanticRevision: lookup.semanticRevision, readEvidenceIds: [evidenceId], readObjectIds: storeId ? [storeId, controllerId, dependencyId] : [], queryIds: [], commands: [
				{ kind: 'element', ref: '@feature', element: { kind: 'feature', name }, evidenceIds: [evidenceId] },
				...(storeId ? [] : [{ kind: 'element', ref: '@orders', element: { kind: 'resource', name: 'Orders' }, evidenceIds: [evidenceId] }]),
				...(controllerId ? [] : [
					{ kind: 'element', ref: '@controller', element: { kind: 'controller', name: 'Order Controller' }, evidenceIds: [evidenceId] },
					{ kind: 'relation', ref: '@storage', relation: { kind: 'dependency', from: '@controller', to: '@orders', name: 'Uses the shared order store' }, evidenceIds: [evidenceId] }
				]),
				{ kind: 'view', ref: '@view', name: `${name} Structure`, viewKind: 'structure', intent, featureId: '@feature', elementIds: [controllerId ?? '@controller', storeId ?? '@orders'], relationIds: [dependencyId ?? '@storage'] }
			]
		});
		assert.equal(proposal.data.status, 'ready');
		storeId ??= proposal.data.aliases['@orders'];
		controllerId ??= proposal.data.aliases['@controller'];
		dependencyId ??= proposal.data.aliases['@storage'];
		const preview = await tool('specsplice_view_preview', { proposalId });
		assert.equal(preview.data.views[0].readiness.reviewable, true);
		assert.match(await readFile(preview.data.images[0].path, 'utf8'), /<svg/);
		await tool('specsplice_task_update', { id: taskId, intent, status: 'ready', gaps: [], proposalId });
	}
	const id = { sessionId: opened.sessionId };
	const status = async () => (await call({ operation: 'exploration', snapshot: context.snapshot, request: JSON.stringify({ action: 'status', ...id }) })).data;
	const mandatoryTask = async viewKind => {
		const current = await status();
		const task = current.plan.items.find(item => item.id === current.nextTaskId);
		assert.deepEqual([current.phase, task.requiredC4, task.viewKind], ['diagrams', true, viewKind]);
		return task;
	};
	const completeMandatory = async (task, commands, readObjectIds) => {
		const running = await tool('specsplice_task_update', { id: task.id, intent: task.intent, status: 'running', gaps: [] });
		const proposalId = randomUUID();
		const proposal = await tool('specsplice_model_propose', { proposalId, taskId: task.id, baseSemanticRevision: running.semanticRevision, readEvidenceIds: [evidenceId], readObjectIds, queryIds: [], commands });
		assert.equal(proposal.data.status, 'ready');
		await tool('specsplice_view_preview', { proposalId });
		await tool('specsplice_task_update', { id: task.id, intent: task.intent, status: 'ready', gaps: [], proposalId });
		return proposal.data.aliases;
	};
	const containers = await mandatoryTask('c4Container');
	const architecture = await completeMandatory(containers, [
		{ kind: 'element', ref: '@system', element: { kind: 'system', name: 'Order Shop', scope: 'governed' }, evidenceIds: [evidenceId] },
		{ kind: 'element', ref: '@application', element: { kind: 'container', name: 'Order HTTP Application', runtimeKind: 'service' }, evidenceIds: [evidenceId] },
		{ kind: 'ownership', ref: '@applicationOwner', elementId: '@application', ownerId: '@system', role: 'architecture' },
		{ kind: 'ownership', ref: '@controllerOwner', elementId: controllerId, ownerId: '@application', role: 'architecture' },
		{ kind: 'ownership', ref: '@ordersOwner', elementId: storeId, ownerId: '@application', role: 'architecture' },
		{ kind: 'view', ref: '@view', name: containers.name, viewKind: 'c4Container', intent: containers.intent, subjectId: '@system', contextIds: [], elementIds: ['@system', '@application'], relationIds: [] }
	], [controllerId, storeId]);
	const components = await mandatoryTask('c4Component');
	assert.equal(components.requiredC4SubjectId, architecture['@application']);
	await completeMandatory(components, [
		{ kind: 'view', ref: '@view', name: components.name, viewKind: 'c4Component', intent: components.intent, subjectId: architecture['@application'], contextIds: [], elementIds: [architecture['@application'], controllerId, storeId], relationIds: [dependencyId] }
	], [architecture['@application'], controllerId, storeId, dependencyId]);
	assert.equal(await readFile(join(root, 'checkout.mjs'), 'utf8'), source);
	assert.equal(await readFile(context.model, 'utf8'), publishedModel);
	const { data: { phase, usage: { toolCalls, readBytes } } } = await call({ operation: 'exploration', snapshot: context.snapshot, request: JSON.stringify({ action: 'status', ...id }) });
	assert.equal(phase, 'audit');
	const auditor = new Client({ name: 'specsplice-packaged-auditor', version: '1' });
	t.after(() => auditor.close());
	const invocation = { checkpoint: { phase, toolCalls, readBytes }, turnId: 'packaged-audit' };
	await auditor.connect(new StdioClientTransport({ command: mcp.command, args: [...mcp.args, JSON.stringify(invocation)] }));
	assert.ok((await auditor.listTools()).tools.some(tool => tool.name === 'specsplice_audit_submit'));
	const audit = async (name, args = {}) => {
		const response = await auditor.callTool({ name, arguments: args });
		assert.deepEqual(response.structuredContent.diagnostics, [], name);
		return response.structuredContent.data;
	};
	const inspect = async (name, args = {}) => {
		let cursor;
		do {
			({ objects: { nextCursor: cursor } } = await audit(name, { ...args, ...(cursor ? { cursor } : {}) }));
		} while (cursor);
	};
	const audited = await audit('specsplice_audit_inventory');
	for (const { id: viewId } of audited.views) { await inspect('specsplice_audit_diagram', { viewId }); }
	await audit('specsplice_source_read', { file: file.path, revision: file.revision });
	await inspect('specsplice_audit_reuse');
	await audit('specsplice_audit_submit', { summary: 'Verified the shared orders store in the checkout and refund views.', findings: [] });
	const review = await call({ operation: 'exploration', snapshot: context.snapshot, request: JSON.stringify({ action: 'review', sessionId: opened.sessionId }) });
	assert.deepEqual([review.data.proposal.status, review.data.images.length, review.data.plan.items.length], ['ready', 4, 4]);
	assert.ok(review.data.proposal.views.filter(view => view.featureId).every(view => view.nodes.some(node => node.elementId === storeId)));
	const componentView = review.data.proposal.views.find(view => view.kind === 'c4Component');
	assert.deepEqual([componentView.subjectId, componentView.nodes.map(node => node.elementId).sort(), componentView.relationIds], [architecture['@application'], [architecture['@application'], controllerId, storeId].sort(), [dependencyId]]);
	assert.equal(await readFile(context.model, 'utf8'), publishedModel);
});
