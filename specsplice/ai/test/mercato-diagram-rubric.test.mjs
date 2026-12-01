import '../../scripts/source-loader.mjs';
import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { diagramFeatureChecks, mercatoDiagramChecks } from '../../scripts/diagram-feature-rubric.mjs';

const { createCodeEngine } = await import('../../runtime/nativeHost.ts');
const { executeDiagramExploration, readExplorationSession } = await import('../diagramSession.ts');

test('Marketplace feature rubric checks grounded views and rejects split order identity', async t => {
	const root = await mkdtemp(join(tmpdir(), 'specsplice-mercato-diagram-rubric-'));
	t.after(() => rm(root, { recursive: true, force: true }));
	await cp(new URL('../../examples/user-guide/08-marketplace-codebase/', import.meta.url), root, { recursive: true });
	const context = JSON.parse(await createCodeEngine().execute(JSON.stringify({ operation: 'import', root })));
	const { sessionId, semanticRevision } = await executeDiagramExploration(context.snapshot, { action: 'open', workflow: 'project', featureWorkflow: true, model: 'deterministic-fixture' });
	let revision = semanticRevision;
	const call = (action, other) => executeDiagramExploration(context.snapshot, { action, sessionId, ...other });
	const tool = async (name, arguments_) => {
		const response = await call('tool', { tool: name, arguments: arguments_ });
		assert.deepEqual(response.diagnostics, [], name);
		revision = response.semanticRevision;
		return response.data;
	};
	const anchor = async (symbol, file) => {
		const { page } = await tool('specsplice_source_search', { mode: 'symbol', query: symbol, filePrefix: file, role: 'runtime' });
		return page.items.find(item => item.name === symbol).evidence.id;
	};
	const checkout = await anchor('checkout', 'src/checkout.mjs');
	const returns = await anchor('returnOrder', 'src/returns.mjs');
	const orders = await anchor('createOrderStore', 'src/orders.mjs');
	const server = await anchor('createMarketplaceServer', 'src/server.mjs');
	const features = [
		{ id: 'checkout', name: 'Checkout', description: 'Confirms an approved order', evidenceIds: [checkout], dependsOn: [] },
		{ id: 'returns', name: 'Returns', description: 'Requests a return for a saved order', evidenceIds: [returns], dependsOn: ['checkout'] }
	];
	await tool('specsplice_feature_catalog', { features });
	const systemPlan = [
		{ id: 'containers', name: 'Marketplace Containers', viewKind: 'c4Container', intent: 'Show the evidenced HTTP application boundary', rationale: 'Declare the shared runtime scope', dependsOn: [] },
		{ id: 'components', name: 'HTTP Application Components', viewKind: 'c4Component', intent: 'Show the shared server and in-memory order store', rationale: 'Populate the container detail from implementation', dependsOn: ['containers'] }
	];
	await tool('specsplice_diagram_plan', { items: systemPlan });
	const stageSystem = async (item, commands, readObjectIds = []) => {
		await tool('specsplice_task_update', { id: item.id, intent: item.intent, status: 'running', gaps: [] });
		const proposalId = `${item.id}-first`;
		const result = await tool('specsplice_model_propose', { taskId: item.id, proposalId, baseSemanticRevision: revision, readEvidenceIds: [server, orders], queryIds: [], readObjectIds, commands });
		await tool('specsplice_view_preview', { proposalId });
		await tool('specsplice_task_update', { id: item.id, intent: item.intent, status: 'ready', gaps: [], proposalId });
		return result.aliases;
	};
	const architecture = await stageSystem(systemPlan[0], [
		{ kind: 'element', ref: '@system', evidenceIds: [server], element: { kind: 'system', name: 'Marketplace', scope: 'governed' } },
		{ kind: 'element', ref: '@app', evidenceIds: [server], element: { kind: 'container', name: 'HTTP Application', runtimeKind: 'service' } },
		{ kind: 'ownership', ref: '@appOwner', elementId: '@app', ownerId: '@system', role: 'architecture' },
		{ kind: 'view', ref: '@view', name: systemPlan[0].name, viewKind: 'c4Container', intent: systemPlan[0].intent, elementIds: ['@system', '@app'], relationIds: [], subjectId: '@system', contextIds: [] }
	]);
	const shared = await stageSystem(systemPlan[1], [
		{ kind: 'element', ref: '@server', evidenceIds: [server], element: { kind: 'component', name: 'HTTP Server' } },
		{ kind: 'element', ref: '@order', evidenceIds: [orders], element: { kind: 'resource', name: 'Order Store' } },
		{ kind: 'ownership', ref: '@serverOwner', elementId: '@server', ownerId: architecture['@app'], role: 'architecture' },
		{ kind: 'ownership', ref: '@orderOwner', elementId: '@order', ownerId: architecture['@app'], role: 'architecture' },
		{ kind: 'relation', ref: '@stores', evidenceIds: [server], relation: { kind: 'dependency', from: '@server', to: '@order', name: 'Shares the order store' } },
		{ kind: 'view', ref: '@view', name: systemPlan[1].name, viewKind: 'c4Component', intent: systemPlan[1].intent, elementIds: [architecture['@app'], '@server', '@order'], relationIds: ['@stores'], subjectId: architecture['@app'], contextIds: [] }
	], [architecture['@app']]);
	const stage = async (feature, order, relationKind) => {
		const taskId = `${feature.id}-structure`, diagramName = `${feature.name} Structure`;
		const [evidence] = feature.evidenceIds;
		await tool('specsplice_diagram_plan', { featureId: feature.id, items: [{ id: taskId, name: diagramName, viewKind: 'structure', intent: feature.description, rationale: 'Shows the dependency on the shared order store', dependsOn: [] }] });
		await tool('specsplice_task_update', { id: taskId, intent: feature.description, status: 'running', gaps: [] });
		const proposalId = `${feature.id}-first`;
		const result = await tool('specsplice_model_propose', { taskId, proposalId, baseSemanticRevision: revision, readEvidenceIds: [evidence, orders], queryIds: [], readObjectIds: order ? [order] : [], commands: [
			{ kind: 'element', ref: '@feature', evidenceIds: [evidence], element: { kind: 'feature', name: feature.name } },
			{ kind: 'element', ref: '@action', evidenceIds: [evidence], element: { kind: 'action', name: feature.description } },
			...(order ? [] : [{ kind: 'element', ref: '@order', evidenceIds: [orders], element: { kind: 'resource', name: 'Order Store' } }]),
			{ kind: 'relation', ref: '@orderAccess', evidenceIds: [evidence], relation: { kind: relationKind, from: '@action', to: order ?? '@order', name: relationKind === 'write' ? 'Saves order' : 'Reads order' } },
			{ kind: 'view', ref: '@view', name: diagramName, viewKind: 'structure', intent: feature.description, elementIds: ['@action', order ?? '@order'], relationIds: ['@orderAccess'], featureId: '@feature' }
		] });
		await tool('specsplice_view_preview', { proposalId });
		await tool('specsplice_task_update', { id: taskId, intent: feature.description, status: 'ready', gaps: [], proposalId });
		return result.aliases;
	};
	await stage(features[0], shared['@order'], 'write');
	const lookup = await tool('specsplice_model_query', { collection: 'elements', match: { name: 'Order Store', kind: 'resource', evidenceIds: [orders] } });
	assert.equal(lookup.candidates[0].id, shared['@order']);
	await stage(features[1], lookup.candidates[0].id, 'read');
	const { data: { phase, usage: { toolCalls, readBytes } } } = await call('status');
	assert.equal(phase, 'audit');
	const audit = async (tool, arguments_ = {}) => {
		const response = await call('tool', { tool, arguments: arguments_, checkpoint: { phase, toolCalls, readBytes }, turnId: 'mercato-rubric-audit' });
		assert.deepEqual(response.diagnostics, [], tool);
		return response.data;
	};
	const inspect = async (tool, args = {}) => {
		let cursor;
		do {
			({ objects: { nextCursor: cursor } } = await audit(tool, { ...args, ...(cursor ? { cursor } : {}) }));
		} while (cursor);
	};
	const inventory = await audit('specsplice_audit_inventory');
	for (const { id: viewId } of inventory.views) { await inspect('specsplice_audit_diagram', { viewId }); }
	await audit('specsplice_source_search', { query: 'createOrderStore', mode: 'symbol', filePrefix: 'src/orders.mjs' });
	await inspect('specsplice_audit_reuse');
	await audit('specsplice_audit_submit', { summary: 'Both feature diagrams use the same evidenced order store.', findings: [] });
	const review = await call('review');
	const artifact = JSON.parse(await readFile(review.data.reviewFile, 'utf8'));
	const session = await readExplorationSession(root, sessionId);
	const checks = [...diagramFeatureChecks(session, review), ...mercatoDiagramChecks(session, review, artifact)];
	assert.deepEqual(checks.filter(check => !check.passed), []);
	const split = structuredClone(review), returnsView = split.data.proposal.views.at(-1);
	returnsView.nodes.find(node => node.elementId === shared['@order']).elementId = 'cloned-order';
	session.featureCatalog.features[1].evidenceIds = [checkout];
	assert.deepEqual(mercatoDiagramChecks(session, split, artifact).filter(check => !check.passed).map(check => check.id), ['mercato-feature-runtime-evidence', 'mercato-canonical-order-reuse']);
});
