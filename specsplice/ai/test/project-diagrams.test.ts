import '../../scripts/source-loader.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
const { createDiagramMcpServer } = await import('../diagram-mcp.mjs');
const { createCodeEngine } = await import('../../runtime/nativeHost.ts');
const { executeDiagramExploration, readExplorationSession } = await import('../diagramSession.ts');
const { active } = await import('../../runtime/projectStore.ts');
const { contentHash } = await import('../../runtime/sourceChanges.ts');
const { canonicalJson } = await import('../../../src/vs/workbench/contrib/specsplice/common/modelSerialization.ts');
const { maximumSafeDiagramExplorationBudget } = await import('../../../src/vs/workbench/contrib/specsplice/common/diagramExplorationBudget.ts');
const { emptyFoundation } = await import('../../../src/vs/workbench/contrib/specsplice/common/modelFoundation.ts');

const baselineViewIds = ['architecture.containers', 'architecture.components'];

/** Existing workflow tests start from a project whose C4 coverage has already been authored. */
async function seedArchitecture(context, completeness = 'complete') {
	if (completeness === 'empty') { return; }
	const imported = JSON.parse(await readFile(context.model, 'utf8'));
	const model = {
		version: 5, id: imported.id, name: imported.name,
		semantics: { elements: [
			{ id: 'architecture.system', name: 'Existing Project', kind: 'system', scope: 'governed' },
			{ id: 'architecture.container', name: 'Existing Runtime', kind: 'container', runtimeKind: 'service' },
			{ id: 'architecture.component', name: 'Existing Module', kind: 'component' }
		], relations: [] },
		views: [
			{ id: baselineViewIds[0], name: 'Existing Containers', kind: 'c4Container', subjectId: 'architecture.system', contextIds: [], nodes: [{ elementId: 'architecture.system', x: 0, y: 0 }, { elementId: 'architecture.container', x: 260, y: 0 }], relationIds: [] },
			...(completeness !== 'partial' ? [{ id: baselineViewIds[1], name: 'Existing Components', kind: 'c4Component', subjectId: 'architecture.container', contextIds: [], nodes: [{ elementId: 'architecture.container', x: 0, y: 0 }, { elementId: 'architecture.component', x: 260, y: 0 }], relationIds: [] }] : [])
		],
		codeMappings: [], verifications: [],
		foundation: { ...emptyFoundation(), ownership: [
			{ id: 'architecture.ownsContainer', ownerId: 'architecture.system', elementId: 'architecture.container', role: 'architecture' },
			{ id: 'architecture.ownsComponent', ownerId: 'architecture.container', elementId: 'architecture.component', role: 'architecture' }
		] }
	};
	if (completeness === 'multiple') {
		model.semantics.elements.push({ id: 'architecture.worker', name: 'Existing Worker', kind: 'container', runtimeKind: 'service' }, { id: 'architecture.job', name: 'Existing Job', kind: 'component' });
		model.foundation.ownership.push({ id: 'architecture.ownsWorker', ownerId: 'architecture.system', elementId: 'architecture.worker', role: 'architecture' }, { id: 'architecture.ownsJob', ownerId: 'architecture.worker', elementId: 'architecture.job', role: 'architecture' });
		model.views[0].nodes.push({ elementId: 'architecture.worker', x: 520, y: 0 });
	}
	await writeFile(context.model, JSON.stringify(model));
}

const newViews = model => model.views.filter(view => !baselineViewIds.includes(view.id));
const newElements = model => model.semantics.elements.filter(element => !element.id.startsWith('architecture.'));

async function fixture(t, options = { architecture: 'complete' }) {
	const root = await mkdtemp(join(tmpdir(), 'specsplice-project-diagrams-'));
	t.after(() => rm(root, { recursive: true, force: true }));
	const source = 'export function checkout(store) { return store.save(); }\n';
	await writeFile(join(root, 'checkout.mjs'), source);
	const context = JSON.parse(await createCodeEngine().execute(JSON.stringify({ operation: 'import', root, syntaxOnly: true })));
	await seedArchitecture(context, options.architecture);
	const opened = await executeDiagramExploration(context.snapshot, { action: 'open', workflow: 'project' });
	let revision = opened.semanticRevision;
	const request = input => executeDiagramExploration(context.snapshot, { sessionId: opened.sessionId, ...input });
	const tool = async (name, args) => {
		const result = await request({ action: 'tool', tool: name, arguments: args });
		assert.deepEqual(result.diagnostics, []);
		revision = result.semanticRevision;
		return result;
	};
	const plan = [
		{ id: 'overview', name: 'Runtime Overview', viewKind: 'structure', intent: 'Runtime responsibilities', rationale: 'Orient the reader', dependsOn: [] },
		{ id: 'save', name: 'Save Todo', viewKind: 'sequence', intent: 'One save request', rationale: 'Explain the save interaction', parentId: 'overview', dependsOn: ['overview'] }
	];
	await tool('specsplice_diagram_plan', { items: plan });
	const inventory = await tool('specsplice_project_inspect', {}), file = inventory.data.files.items.find(file => file.path === 'checkout.mjs');
	const read = await tool('specsplice_source_read', { file: file.path, revision: file.revision });
	const evidenceId = read.data.evidence.id;
	const propose = (proposalId, commands, extra = {}) => tool('specsplice_model_propose', { proposalId, baseSemanticRevision: revision, readEvidenceIds: [evidenceId], readObjectIds: [], queryIds: [], commands, ...extra });
	const overviewCommands = [
		{ kind: 'element', ref: '@api', element: { kind: 'component', name: 'Todo API' }, evidenceIds: [evidenceId] },
		{ kind: 'element', ref: '@store', element: { kind: 'resource', name: 'Todo Store' }, evidenceIds: [evidenceId] },
		{ kind: 'view', ref: '@overview', name: 'Runtime Overview', viewKind: 'structure', intent: 'Runtime responsibilities', elementIds: ['@api', '@store'], relationIds: [] }
	];
	const overview = await propose('overview-1', overviewCommands);
	const ready = async (id, proposalId) => { await tool('specsplice_task_update', { id, intent: id, status: 'running', gaps: [] }); await tool('specsplice_task_update', { id, intent: id, status: 'ready', gaps: [], proposalId }); };
	await ready('overview', 'overview-1');
	const details = async () => {
		const { '@api': api, '@store': store } = overview.data.aliases;
		await propose('save-1', [
			{ kind: 'scenario', ref: '@save', trigger: 'Save a todo', scope: 'One save request', participantIds: [api, store], evidenceIds: [evidenceId], occurrences: [{ ref: '@call', from: api, to: store, name: 'save', evidenceIds: [evidenceId] }], order: [], alternatives: [] },
			{ kind: 'view', ref: '@sequence', name: 'Save Todo', viewKind: 'sequence', intent: 'One save request', elementIds: [api, store], relationIds: [], scenarioId: '@save' }
		]);
		await ready('save', 'save-1');
	};
	return { root, source, context, opened, request, tool, propose, plan, overview, overviewCommands, ready, details };
}

test('complete generation stages shared objects and different notations, then applies one reviewed transaction', async t => {
	const f = await fixture(t), initial = await active(f.root), modelBefore = await readFile(f.context.model, 'utf8');
	const incomplete = await f.request({ action: 'review' });
	assert.equal(incomplete.data.proposal.status, 'invalid');
	await f.details();
	assert.equal(await active(f.root), initial);
	assert.equal(await readFile(f.context.model, 'utf8'), modelBefore);
	const review = await f.request({ action: 'review' });
	assert.deepEqual([review.data.proposal.status, review.data.images.length, review.data.proposal.views.map(view => view.kind)], ['ready', 2, ['structure', 'sequence']]);
	await assert.rejects(f.request({ action: 'publish', proposalId: 'overview-1' }), /projectReviewRequired/);
	const applied = await f.request({ action: 'publishAll', reviewId: review.data.reviewId });
	const model = JSON.parse(await readFile(join(applied.data.snapshot, 'model.ordito.json'), 'utf8'));
	assert.deepEqual(newViews(model).map(view => view.kind), ['structure', 'sequence']);
	assert.deepEqual(model.views.filter(view => baselineViewIds.includes(view.id)).map(view => view.id), baselineViewIds);
	assert.equal(newElements(model).length, 2);
	const pointer = await active(f.root);
	await f.request({ action: 'publishAll', reviewId: review.data.reviewId });
	assert.equal(await active(f.root), pointer);
	assert.equal(await readFile(join(f.root, 'checkout.mjs'), 'utf8'), f.source);
});

test('diagram resume waits for a previous process to release the project lock, while queued cancellation keeps ordering', { timeout: 15000 }, async t => {
	const f = await fixture(t);
	const lockModule = new URL('../../runtime/projectStore.ts', import.meta.url).href;
	const child = spawn(process.execPath, ['--input-type=module', '--eval', `import { lock } from ${JSON.stringify(lockModule)};
		await lock(${JSON.stringify(await realpath(f.root))}, async () => { process.stdout.write('held\\n'); await new Promise(resolve => { process.stdin.once('end', resolve); process.stdin.resume(); }); });`], { stdio: ['pipe', 'pipe', 'pipe'] });
	const exited = once(child, 'exit');
	t.after(async () => { if (child.exitCode === null) { child.kill(); } await exited; });
	assert.equal(String(await Promise.race([once(child.stdout, 'data').then(([data]) => data), exited.then(() => { throw new Error('Lock holder exited before acquiring its lock'); })])), 'held\n');
	let indicateWait!: () => void;
	const waiting = new Promise<void>(resolve => { indicateWait = resolve; });
	const open = (model: string, signal?: AbortSignal, onWait?: () => void) => executeDiagramExploration(f.context.snapshot, { action: 'open', sessionId: f.opened.sessionId, model }, signal, undefined, onWait);
	const first = open('first-resume', undefined, indicateWait);
	await Promise.race([waiting, first.then(() => { throw new Error('Should not open while the external lock is held'); })]);
	// Lock-free status remains responsive; an abandoned request must not write or let its successor overtake the first.
	assert.notEqual((await f.request({ action: 'status' })).data.model, 'first-resume');
	const cancellation = new AbortController();
	const cancelled = assert.rejects(open('cancelled-resume', cancellation.signal), { name: 'AbortError' });
	await delay(50);
	cancellation.abort();
	await cancelled;
	const third = open('next-resume');
	child.stdin.end();
	assert.deepEqual(await exited, [0, null]);
	assert.deepEqual([(await first).data.model, (await third).data.model, (await f.request({ action: 'status' })).data.model], ['first-resume', 'next-resume', 'next-resume']);
	assert.ok(!(await readExplorationSession(f.root, f.opened.sessionId)).runs?.some(run => run.model === 'cancelled-resume'));
});

test('a changed plan or source blocks the entire reviewed batch without publishing a subset', async t => {
	const f = await fixture(t); await f.details();
	const review = await f.request({ action: 'review' }), initial = await active(f.root);
	await f.tool('specsplice_diagram_plan', { items: f.plan.map(item => ({ ...item, rationale: item.rationale + ' revised' })) });
	await assert.rejects(f.request({ action: 'publishAll', reviewId: review.data.reviewId }), /projectReviewChanged/);
	const refreshed = await f.request({ action: 'review' });
	await writeFile(join(f.root, 'checkout.mjs'), f.source + '// changed\n');
	await assert.rejects(f.request({ action: 'publishAll', reviewId: refreshed.data.reviewId }), /projectNotReady/);
	assert.equal(await active(f.root), initial);
});

test('a correction preserves shared IDs, invalidates dependent reads and survives reopening without losing drafts', async t => {
	const f = await fixture(t); await f.details();
	const before = await readExplorationSession(f.root, f.opened.sessionId);
	await f.propose('overview-2', f.overviewCommands.map(command => command.kind === 'element' && command.ref === '@api' ? { ...command, element: { ...command.element, name: 'Revised Todo API' } } : command), { supersedes: 'overview-1' });
	const after = await readExplorationSession(f.root, f.opened.sessionId);
	assert.deepEqual(after.proposals.at(-1).aliases, before.proposals[0].aliases);
	const reopened = await f.request({ action: 'open', featureWorkflow: true });
	assert.equal(reopened.data.phase, undefined);
	assert.ok(reopened.data.batch.blockers.length);
	assert.equal(reopened.data.proposals.length, 2);
	const review = await f.request({ action: 'review' });
	assert.equal(review.data.proposal.status, 'invalid');
	await assert.rejects(f.request({ action: 'publishAll', reviewId: review.data.reviewId }), /projectNotReady/);
});

test('planning rejects cycles and unsupported notations and records explicit exclusions', async t => {
	const f = await fixture(t);
	const cycle = await f.request({ action: 'tool', tool: 'specsplice_diagram_plan', arguments: { items: f.plan.map(item => item.id === 'overview' ? { ...item, dependsOn: ['save'] } : item) } });
	assert.match(cycle.diagnostics[0].code, /diagramPlanCycle/);
	const unsupported = await f.request({ action: 'tool', tool: 'specsplice_diagram_plan', arguments: { items: [{ ...f.plan[0], viewKind: 'state' }] } });
	assert.equal(unsupported.diagnostics[0].code, 'invalidToolArguments');
	const missingReason = await f.request({ action: 'tool', tool: 'specsplice_task_update', arguments: { id: 'save', intent: 'Save request', status: 'cancelled', gaps: [] } });
	assert.equal(missingReason.diagnostics[0].code, 'diagramExclusionReasonRequired');
	await f.tool('specsplice_task_update', { id: 'save', intent: 'Save request', status: 'cancelled', gaps: ['No sufficient evidence for the behavioral view'] });
	assert.equal((await f.request({ action: 'review' })).data.proposal.status, 'ready');
});


test('an explicitly excluded invalid draft remains recorded but cannot leak into the final transaction', async t => {
	const f = await fixture(t);
	const invalid = await f.propose('unusable-class', [{ kind: 'view', ref: '@classes', name: 'Unusable Class View', viewKind: 'class', intent: 'Unavailable class detail', elementIds: [f.overview.data.aliases['@api']], relationIds: [] }]);
	assert.equal(invalid.data.status, 'invalid');
	assert.equal((await f.request({ action: 'review' })).data.proposal.status, 'invalid');
	await f.tool('specsplice_task_update', { id: 'save', intent: 'Save request', status: 'cancelled', proposalId: 'unusable-class', gaps: ['The available evidence cannot support this detail view'] });
	const review = await f.request({ action: 'review' });
	assert.deepEqual([review.data.proposal.status, review.data.images.length, review.data.tasks.find(task => task.id === 'save').status], ['ready', 1, 'cancelled']);
	const applied = await f.request({ action: 'publishAll', reviewId: review.data.reviewId });
	const model = JSON.parse(await readFile(join(applied.data.snapshot, 'model.ordito.json'), 'utf8'));
	assert.deepEqual(newViews(model).map(view => view.name), ['Runtime Overview']);
	assert.equal((await readExplorationSession(f.root, f.opened.sessionId)).proposals.find(proposal => proposal.id === 'unusable-class').excludedByPlan, 'save');
});

test('changing stored draft content invalidates the final review even if its request fingerprint was kept', async t => {
	const f = await fixture(t); await f.details();
	const review = await f.request({ action: 'review' }), initial = await active(f.root);
	const session = await readExplorationSession(f.root, f.opened.sessionId);
	session.proposals[0].patch.find(patch => patch.collection === 'elements').value.description = 'Changed after the user reviewed the diagrams';
	await writeFile(join(f.root, '.ordito/exploration', session.id + '.json'), JSON.stringify(session));
	await assert.rejects(f.request({ action: 'publishAll', reviewId: review.data.reviewId }), /projectReviewChanged/);
	assert.equal(await active(f.root), initial);
});

test('resuming exposes orphan invalid attempts and archives them without losing the valid planned diagrams', async t => {
	const f = await fixture(t); await f.details();
	const bad = await f.propose('obsolete-class-attempt', [{ kind: 'view', ref: '@bad', name: 'Unusable class view', viewKind: 'class', intent: 'Old attempt', elementIds: [f.overview.data.aliases['@api']], relationIds: [] }]);
	assert.equal(bad.data.status, 'invalid');
	const before = await f.request({ action: 'review' });
	assert.equal(before.data.proposal.status, 'invalid');
	const inspected = await f.tool('specsplice_project_inspect', {});
	assert.ok(inspected.data.exploration.drafts.some(draft => draft.id === 'obsolete-class-attempt' && draft.status === 'invalid'));
	await f.tool('specsplice_proposal_discard', { proposalId: 'obsolete-class-attempt', reason: 'Replaced by the valid diagrams already linked to the plan' });
	const after = await f.request({ action: 'review' });
	const journal = await readExplorationSession(f.root, f.opened.sessionId);
	assert.deepEqual([after.data.proposal.status, after.data.images.length, journal.proposals.find(proposal => proposal.id === 'obsolete-class-attempt')?.discardedReason, await readFile(join(f.root, 'checkout.mjs'), 'utf8')], ['ready', 2, 'Replaced by the valid diagrams already linked to the plan', f.source]);
	const refused = await f.request({ action: 'tool', tool: 'specsplice_proposal_discard', arguments: { proposalId: 'overview-1', reason: 'Must not discard a valid assigned diagram' } });
	assert.equal(refused.diagnostics[0].code, 'proposalCannotBeDiscarded');
});

test('ready task updates reject nonexistent or invalid proposals instead of reporting false completion', async t => {
	const f = await fixture(t);
	await f.tool('specsplice_task_update', { id: 'save', intent: 'save', status: 'running', gaps: [] });
	const result = await f.request({ action: 'tool', tool: 'specsplice_task_update', arguments: { id: 'save', intent: 'save', status: 'ready', gaps: [], proposalId: 'missing' } });
	assert.equal(result.diagnostics[0].code, 'plannedProposalNotReady');
	assert.equal((await f.request({ action: 'status' })).data.tasks.find(task => task.id === 'save')?.status, 'running');
});

test('a structure-only legacy project plan queues mandatory C4 work and cannot publish an exclusion', async t => {
	const f = await fixture(t, { architecture: 'empty' });
	const initial = await active(f.root), baseline = await readFile(f.context.model, 'utf8');
	await f.details();
	const status = (await f.request({ action: 'status' })).data;
	const required = status.plan.items.filter(item => item.requiredC4);
	assert.ok(required.some(item => item.viewKind === 'c4Container'));
	assert.ok(required.every(item => status.tasks.some(task => task.id === item.id && task.status === 'queued')));
	const review = await f.request({ action: 'review' });
	assert.equal(review.data.proposal.status, 'invalid');
	await assert.rejects(f.request({ action: 'publishAll', reviewId: review.data.reviewId }), /projectNotReady/);
	const cancellation = await f.request({ action: 'tool', tool: 'specsplice_task_update', arguments: { id: required[0].id, intent: required[0].intent, status: 'cancelled', gaps: ['The optional structure view is enough'] } });
	assert.equal(cancellation.diagnostics[0].code, 'mandatoryC4DiagramCannotBeCancelled');
	const excluded = await f.request({ action: 'review' });
	assert.equal(excluded.data.proposal.status, 'invalid');
	await assert.rejects(f.request({ action: 'publishAll', reviewId: excluded.data.reviewId }), /projectNotReady/);
	assert.deepEqual([await active(f.root), await readFile(f.context.model, 'utf8'), await readFile(join(f.root, 'checkout.mjs'), 'utf8')], [initial, baseline, f.source]);
});

test('each container needs its own populated components view before publication', async t => {
	const f = await fixture(t, { architecture: 'multiple' });
	await f.details();
	const status = (await f.request({ action: 'status' })).data;
	const required = status.plan.items.filter(item => item.requiredC4);
	assert.deepEqual(required.map(item => [item.viewKind, item.requiredC4SubjectId]), [['c4Component', 'architecture.worker']]);
	const task = required[0];
	const view = elementIds => ({ kind: 'view', ref: '@workerView', name: task.name, viewKind: 'c4Component', intent: task.intent, subjectId: 'architecture.worker', contextIds: [], elementIds, relationIds: [] });
	await f.tool('specsplice_task_update', { id: task.id, intent: task.intent, status: 'running', gaps: [] });
	await f.propose('empty-worker', [view(['architecture.worker'])], { taskId: task.id });
	const emptyReady = await f.request({ action: 'tool', tool: 'specsplice_task_update', arguments: { id: task.id, intent: task.intent, status: 'ready', gaps: [], proposalId: 'empty-worker' } });
	assert.match(emptyReady.diagnostics[0].code, /^mandatoryC4DiagramIncomplete:/);
	const empty = await f.request({ action: 'review' });
	assert.equal(empty.data.proposal.status, 'invalid');
	await assert.rejects(f.request({ action: 'publishAll', reviewId: empty.data.reviewId }), /projectNotReady/);
	await f.tool('specsplice_task_update', { id: task.id, intent: task.intent, status: 'running', gaps: [] });
	await f.propose('populated-worker', [view(['architecture.worker', 'architecture.job'])], { taskId: task.id, supersedes: 'empty-worker' });
	await f.ready(task.id, 'populated-worker');
	const complete = await f.request({ action: 'review' });
	assert.equal(complete.data.proposal.status, 'ready');
	const published = await f.request({ action: 'publishAll', reviewId: complete.data.reviewId });
	const model = JSON.parse(await readFile(join(published.data.snapshot, 'model.ordito.json'), 'utf8'));
	assert.deepEqual(model.views.filter(view => view.kind === 'c4Component').map(view => [view.subjectId, view.nodes.map(node => node.elementId)]).sort(), [
		['architecture.container', ['architecture.container', 'architecture.component']],
		['architecture.worker', ['architecture.worker', 'architecture.job']]
	]);
});

test('expired saved exploration budgets stop before starting a provider and can be explicitly renewed', async t => {
	const f = await fixture(t);
	const file = join(f.root, '.ordito', 'exploration', f.opened.sessionId + '.json');
	const session = await readExplorationSession(f.root, f.opened.sessionId);
	session.created = Date.now() - session.budget.maxDurationMs - 1000;
	await writeFile(file, JSON.stringify(session));
	const status = await f.request({ action: 'status' });
	assert.deepEqual(status.data.budgetStatus.exhausted, ['duration']);
	const config = { version: 1, provider: 'codex', connection: 'cli', executable: '/not-a-provider', model: 'test', timeoutMs: 10000, maxContextBytes: 262144, maxCalls: 1 };
	await assert.rejects(createCodeEngine().execute(JSON.stringify({ operation: 'diagramChat', root: f.root, snapshot: f.context.snapshot, sessionId: f.opened.sessionId, config: JSON.stringify(config), messages: [{ role: 'user', text: 'Resume' }] })), /exploration budget is exhausted/);
	const resumed = await f.request({ action: 'budget', budget: session.budget });
	assert.deepEqual([resumed.data.budgetStatus.exhausted, resumed.data.usage.toolCalls, resumed.data.proposals.length], [[], session.usage.toolCalls, session.proposals.length]);
});

async function featureFixture(t, options = { architecture: 'complete' }) {
	const root = await mkdtemp(join(tmpdir(), 'specsplice-feature-diagrams-'));
	t.after(() => rm(root, { recursive: true, force: true }));
	await writeFile(join(root, 'purchase.mjs'), 'export function purchase(store) { return store.reserve(); }\n');
	await writeFile(join(root, 'returns.mjs'), 'export function returns(store) { return store.release(); }\n');
	const context = JSON.parse(await createCodeEngine().execute(JSON.stringify({ operation: 'import', root, syntaxOnly: true })));
	await seedArchitecture(context, options.architecture);
	const opened = await executeDiagramExploration(context.snapshot, { action: 'open', workflow: 'project', featureWorkflow: true });
	let revision = opened.semanticRevision;
	const request = input => executeDiagramExploration(context.snapshot, { sessionId: opened.sessionId, ...input });
	const call = async (name, args) => request({ action: 'tool', tool: name, arguments: args });
	const tool = async (name, args) => {
		const result = await call(name, args);
		assert.deepEqual(result.diagnostics, []);
		revision = result.semanticRevision;
		return result.data;
	};
	const evidence = async path => {
		const inventory = await tool('specsplice_project_inspect', {});
		const file = inventory.files.items.find(file => file.path === path);
		return (await tool('specsplice_source_read', { file: path, revision: file.revision })).evidence.id;
	};
	const purchase = { id: 'purchase', name: 'Purchase', description: 'Reserve an item', evidenceIds: [await evidence('purchase.mjs')], dependsOn: [] };
	const returns = { id: 'returns', name: 'Returns', description: 'Release an item', evidenceIds: [await evidence('returns.mjs')], dependsOn: ['purchase'] };
	const plan = (id, name, dependsOn = []) => ({ id, name, viewKind: 'structure', intent: 'Explain ' + name, rationale: 'Clarify responsibilities', dependsOn });
	const update = (id, status, proposalId?) => ({ id, intent: id, status, gaps: [], ...(proposalId ? { proposalId } : {}) });
	const proposal = (taskId, proposalId, commands, evidenceIds, supersedes?) => ({ taskId, proposalId, baseSemanticRevision: revision, readEvidenceIds: evidenceIds, readObjectIds: [], queryIds: [], commands, ...(supersedes ? { supersedes } : {}) });
	const commands = (item, feature, elementId = '@feature', store = '@store') => [
		...(elementId.startsWith('@') ? [{ kind: 'element', ref: elementId, element: { kind: 'feature', name: feature.name }, evidenceIds: feature.evidenceIds }] : []),
		...(store.startsWith('@') ? [{ kind: 'element', ref: store, element: { kind: 'resource', name: 'Inventory' }, evidenceIds: feature.evidenceIds }] : []),
		{ kind: 'view', ref: '@view', name: item.name, viewKind: item.viewKind, intent: item.intent, elementIds: [store], relationIds: [], featureId: elementId }
	];
	return { root, opened, request, call, tool, evidence, purchase, returns, plan, update, proposal, commands };
}

test('a new generation checkpoint receives its previously read feature source once within the tool response budget', async t => {
	const f = await featureFixture(t);
	await f.evidence('purchase.mjs'); // A repeated read of the same range still yields a single excerpt.
	await f.tool('specsplice_feature_catalog', { features: [f.purchase, f.returns] });
	await f.tool('specsplice_diagram_plan', { items: [], gaps: ['The existing C4 architecture covers the shared project.'] });
	const { phase, nextFeatureId, usage } = (await f.request({ action: 'status' })).data;
	assert.deepEqual([phase, nextFeatureId], ['planning', f.purchase.id]);
	const inspect = () => f.request({ action: 'tool', tool: 'specsplice_project_inspect', arguments: {}, turnId: 'purchase-plan', checkpoint: { phase, nextFeatureId, toolCalls: usage.toolCalls, readBytes: usage.readBytes } });
	const response = await inspect();
	assert.deepEqual(response.diagnostics, []);
	const source = await readFile(join(f.root, 'purchase.mjs'), 'utf8');
	assert.deepEqual(response.data.exploration.reusableEvidence, [{ id: f.purchase.evidenceIds[0], file: 'purchase.mjs', revision: contentHash(source), start: 0, end: source.length, text: source }]);
	const saved = await readExplorationSession(f.root, f.opened.sessionId);
	assert.equal(saved.usage.readBytes - usage.readBytes, Buffer.byteLength(JSON.stringify(response)));
	assert.equal(saved.evidence.length, 2);
	assert.equal((await inspect()).data.exploration.reusableEvidence, undefined);
	assert.equal((await f.tool('specsplice_project_inspect', {})).exploration.reusableEvidence, undefined);
});

test('saved source excerpts respect old exact read receipts, disclosure bounds, live revisions and remaining bytes', async t => {
	const { reusableCheckpointEvidence } = await import('../diagramCheckpointEvidence.ts');
	const { readSnapshot } = await import('../../code-import/snapshot.ts');
	const f = await featureFixture(t);
	const hit = (await f.tool('specsplice_source_search', { query: 'purchase', mode: 'symbol' })).page.items[0];
	const session = await readExplorationSession(f.root, f.opened.sessionId);
	const state = (await readSnapshot(join(f.root, '.ordito', 'imports', await active(f.root)))).state;
	const excerpts = (bytes = 12000) => reusableCheckpointEvidence(state, session, { phase: 'planning', toolCalls: 0, readBytes: 0 }, 'later', bytes);
	// Older journals recorded only the input fingerprint. A search result is insufficient proof of a prior read.
	for (const call of session.calls) { delete call.sourceRead; }
	const initial = await excerpts();
	assert.deepEqual(initial.map(excerpt => excerpt.id).sort(), [f.purchase.evidenceIds[0], f.returns.evidenceIds[0]].sort());
	assert.ok(initial.every(excerpt => excerpt.id !== hit.evidence.id));
	assert.deepEqual(await excerpts(200), []);
	const limited = await excerpts(Buffer.byteLength(JSON.stringify(initial)) - 1);
	assert.equal(limited.length, 1);
	const purchase = state.files.find(file => file.file === 'purchase.mjs');
	const originalStatus = purchase.status;
	purchase.status = 'excluded';
	assert.deepEqual((await excerpts()).map(excerpt => excerpt.file), ['returns.mjs']);
	purchase.status = originalStatus;
	await writeFile(join(f.root, 'purchase.mjs'), 'changed on disk');
	await rm(join(f.root, 'returns.mjs'));
	assert.deepEqual(await excerpts(), []);
});

test('feature generation cannot advance a structure-only shared plan to audit without C4 coverage', async t => {
	const f = await featureFixture(t, { architecture: 'empty' });
	await f.tool('specsplice_feature_catalog', { features: [] });
	const item = f.plan('overview', 'Project Structure');
	await f.tool('specsplice_diagram_plan', { items: [item] });
	await f.tool('specsplice_task_update', f.update(item.id, 'running'));
	await f.tool('specsplice_model_propose', f.proposal(item.id, 'structure-only', [
		{ kind: 'element', ref: '@module', element: { kind: 'component', name: 'Purchase Module' }, evidenceIds: f.purchase.evidenceIds },
		{ kind: 'view', ref: '@view', name: item.name, viewKind: 'structure', intent: item.intent, elementIds: ['@module'], relationIds: [] }
	], f.purchase.evidenceIds));
	await f.tool('specsplice_view_preview', { proposalId: 'structure-only' });
	await f.tool('specsplice_task_update', f.update(item.id, 'ready', 'structure-only'));
	const status = (await f.request({ action: 'status' })).data;
	assert.equal(status.phase, 'diagrams');
	assert.ok(status.plan.items.some(item => item.id === status.nextTaskId && item.requiredC4 && item.viewKind === 'c4Container'));
	const review = await f.request({ action: 'review' });
	assert.equal(review.data.proposal.status, 'invalid');
	await assert.rejects(f.request({ action: 'publishAll', reviewId: review.data.reviewId }), /projectNotReady/);
});

test('a resumed provider checkpoint can consume the last call of a large exploration budget', async t => {
	const f = await featureFixture(t);
	const session = await readExplorationSession(f.root, f.opened.sessionId);
	session.budget.maxToolCalls = maximumSafeDiagramExplorationBudget.maxToolCalls;
	session.budget.maxReadBytes = 128 * 1024 * 1024;
	session.usage.toolCalls = session.budget.maxToolCalls - 1;
	session.usage.readBytes = 64 * 1024 * 1024;
	await writeFile(join(f.root, '.ordito', 'exploration', session.id + '.json'), JSON.stringify(session));
	const call = (toolCalls: number) => f.request({ action: 'tool', tool: 'specsplice_project_inspect', arguments: {}, turnId: 'resumed', checkpoint: { phase: 'discovery', toolCalls, readBytes: session.usage.readBytes } });
	await assert.rejects(call(Number.MAX_SAFE_INTEGER + 1), /invalidExplorationRequest/);
	const last = await call(session.usage.toolCalls);
	assert.deepEqual(last.diagnostics, []);
	assert.equal((await call(session.budget.maxToolCalls)).diagnostics[0].code, 'sessionBudgetExhausted');
});

test('one provider checkpoint cannot read or advance the next feature phase', async t => {
	const f = await featureFixture(t);
	const start = (await f.request({ action: 'status' })).data;
	const discovery = { phase: 'discovery', toolCalls: start.usage.toolCalls, readBytes: start.usage.readBytes };
	const call = (tool, args, checkpoint = discovery, turnId = 'discovery-turn') => f.request({ action: 'tool', tool, arguments: args, checkpoint, turnId });
	assert.equal((await call('specsplice_diagram_plan', { items: [] })).diagnostics[0].code, 'toolOutsideDiagramCheckpoint');
	const recorded = await call('specsplice_feature_catalog', { features: [f.purchase, f.returns] });
	assert.deepEqual([recorded.diagnostics, recorded.data], [[], { checkpointComplete: true, phase: 'planning' }]);
	const early = await call('specsplice_project_inspect', {});
	assert.deepEqual([early.diagnostics[0].code, early.data], ['diagramCheckpointChanged', { phase: 'planning' }]);
	const current = (await f.request({ action: 'status' })).data;
	const plan = { phase: 'planning', toolCalls: current.usage.toolCalls, readBytes: current.usage.readBytes };
	const inspected = await call('specsplice_project_inspect', {}, plan, 'planning-turn');
	assert.deepEqual([inspected.diagnostics, inspected.data.exploration.phase, inspected.data.exploration.features.map(feature => feature.id), inspected.data.exploration.tasks], [[], 'planning', ['purchase', 'returns'], undefined]);
	assert.deepEqual(inspected.data.exploration.reusableObjects, { elements: 3, relations: 0 });
	const status = (await f.request({ action: 'status' })).data;
	assert.deepEqual(status.usage.modelTurns, ['discovery-turn', 'planning-turn']);
	assert.deepEqual(status.toolActivity.slice(-2).map(({ tool, turnId, state }) => [tool, turnId, state]), [
		['specsplice_feature_catalog', 'discovery-turn', 'complete'],
		['specsplice_project_inspect', 'planning-turn', 'complete']
	]);
});

/** A descriptive C4 project with canonical source evidence, but no authored blueprint. */
async function c4SystemFixture(t) {
	const f = await featureFixture(t, { architecture: 'empty' });
	const evidenceIds = f.purchase.evidenceIds;
	const overview = { ...f.plan('containers', 'Purchase system containers'), viewKind: 'c4Container' };
	const detail = { ...f.plan('components', 'Purchase API components', [overview.id]), viewKind: 'c4Component', parentId: overview.id };
	const unrelated = f.plan('runtime', 'Other Runtime Responsibilities');
	await f.tool('specsplice_feature_catalog', { features: [] });
	await f.tool('specsplice_diagram_plan', { items: [overview, detail, unrelated] });
	const element = (ref: string, element: object) => ({ kind: 'element', ref, element, evidenceIds });
	const ownership = (ref: string, ownerId: string, elementId: string) => ({ kind: 'ownership', ref, ownerId, elementId, role: 'architecture' });
	const view = (item, ref: string, elementIds: string[], subjectId?: string) => ({ kind: 'view', ref, name: item.name, viewKind: item.viewKind, intent: item.intent, elementIds, relationIds: [], ...(subjectId ? { subjectId, contextIds: [] } : {}) });
	const overviewCommands = (scoped = true, owned = true) => [
		element('@system', { kind: 'system', name: 'Purchase System', scope: 'governed' }),
		element('@api', { kind: 'container', name: 'Purchase API', runtimeKind: 'service' }),
		...(owned ? [ownership('@api-owner', '@system', '@api')] : []),
		view(overview, '@view', ['@system', '@api'], scoped ? '@system' : undefined)
	];
	const detailCommands = (api: string, owned = true) => [
		element('@module', { kind: 'component', name: 'Purchase Module' }),
		...(owned ? [ownership('@module-owner', api, '@module')] : []),
		view(detail, '@view', [api, '@module'], api)
	];
	const finish = async (taskId: string, proposalId: string, commands: object[]) => {
		const draft = await f.tool('specsplice_model_propose', f.proposal(taskId, proposalId, commands, evidenceIds));
		assert.equal(draft.status, 'ready');
		await f.tool('specsplice_view_preview', { proposalId });
		await f.tool('specsplice_task_update', f.update(taskId, 'ready', proposalId));
		return draft;
	};
	return { ...f, evidenceIds, overview, detail, unrelated, element, ownership, view, overviewCommands, detailCommands, finish };
}

async function c4CheckpointClient(t, f) {
	const { data } = await f.request({ action: 'status' });
	const checkpoint = { phase: data.phase, nextTaskId: data.nextTaskId, toolCalls: data.usage.toolCalls, readBytes: data.usage.readBytes };
	const { server } = await createDiagramMcpServer(f.root, f.opened.sessionId, { checkpoint, turnId: 'diagram-mcp' });
	const client = new Client({ name: 'checkpoint-client', version: '1' });
	const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
	await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
	t.after(async () => { await client.close(); await server.close(); });
	assert.equal((await client.listTools()).tools.find(tool => tool.name === 'specsplice_model_propose')?.inputSchema.properties?.completeIfClean?.type, 'boolean');
	return async (name, args) => (await client.callTool({ name, arguments: args })).structuredContent;
}

test('automatic and explicit C4 checkpoint completion preserve identical drafts, IDs and layout', async t => {
	const f = await c4SystemFixture(t);
	const journal = join(f.root, '.ordito', 'exploration', f.opened.sessionId + '.json');
	const initial = await readFile(journal);
	const taskId = f.overview.id, proposalId = 'c4-overview';
	let nextId = 0;
	t.mock.method(globalThis.crypto, 'randomUUID', () => '183d46ee-2a3a-461b-a8c0-' + String(++nextId).padStart(12, '0'));
	const run = async (automatic: boolean) => {
		const call = await c4CheckpointClient(t, f);
		await call('specsplice_task_update', f.update(taskId, 'running'));
		const proposal = f.proposal(taskId, proposalId, f.overviewCommands(), f.evidenceIds);
		const submitted = await call('specsplice_model_propose', automatic ? { ...proposal, completeIfClean: true } : proposal);
		assert.deepEqual(submitted.diagnostics, []);
		assert.equal(submitted.data.status, 'ready');
		if (automatic) {
			assert.equal(submitted.data.checkpointComplete, true);
			assert.equal(submitted.data.nextTaskId, f.detail.id);
		} else {
			assert.equal(submitted.data.checkpointComplete, undefined);
			await call('specsplice_view_preview', { proposalId });
			assert.equal((await call('specsplice_task_update', f.update(taskId, 'ready', proposalId))).data.checkpointComplete, true);
		}
		const saved = await readExplorationSession(f.root, f.opened.sessionId);
		const calls = saved.calls.filter(call => call.turnId === 'diagram-mcp');
		assert.deepEqual(calls.map(call => call.tool), ['specsplice_task_update', 'specsplice_model_propose', 'specsplice_view_preview', 'specsplice_task_update']);
		assert.equal(calls.filter(call => /:auto-(?:ready|preview)$/.test(call.id)).length, automatic ? 2 : 0);
		const review = await f.request({ action: 'review' });
		assert.equal(review.data.views.length, 1);
		return { proposals: saved.proposals, tasks: saved.tasks, views: review.data.views, aliases: submitted.data.aliases };
	};
	const manual = await run(false);
	await writeFile(journal, initial);
	nextId = 0;
	assert.deepEqual(await run(true), manual);
});

test('automatic completion keeps a saved proposal resumable after a budget stop and preserves task gaps', async t => {
	const f = await c4SystemFixture(t);
	const call = await c4CheckpointClient(t, f), taskId = f.overview.id, proposalId = 'scoped';
	const gaps = ['Clarify the external integration.'];
	await call('specsplice_task_update', { ...f.update(taskId, 'running'), gaps });
	const propose = (id, commands) => call('specsplice_model_propose', { ...f.proposal(taskId, id, commands, f.evidenceIds), completeIfClean: true });
	assert.equal((await propose('unscoped', f.overviewCommands(false))).diagnostics[0].code, 'mandatoryC4ScopeRequired');
	const { data: before } = await f.request({ action: 'status' });
	await f.request({ action: 'budget', budget: { ...before.budget, maxToolCalls: before.usage.toolCalls + 1 } });
	const submitted = await propose(proposalId, f.overviewCommands());
	assert.deepEqual([submitted.diagnostics[0].code, submitted.data.proposalId, submitted.data.status], ['sessionBudgetExhausted', proposalId, 'ready']);
	const pending = await f.request({ action: 'status' });
	assert.deepEqual([pending.data.tasks[0].status, pending.data.tasks[0].proposalId, pending.data.tasks[0].previewedProposalId], ['running', proposalId, undefined]);
	await f.request({ action: 'budget', budget: before.budget });
	const retry = await propose(proposalId, f.overviewCommands());
	assert.deepEqual([retry.diagnostics[0].code, retry.data.gaps], ['diagramTaskNeedsReview', gaps]);
	const saved = await readExplorationSession(f.root, f.opened.sessionId);
	assert.deepEqual([saved.tasks[0].status, saved.tasks[0].previewedProposalId, saved.tasks[0].gaps, saved.proposals.length], ['running', proposalId, gaps, 1]);
	const ready = await call('specsplice_task_update', f.update(taskId, 'ready', proposalId));
	assert.deepEqual([ready.diagnostics, ready.data.checkpointComplete], [[], true]);
});

test('a layout-only change after preview needs another preview before automatic completion', async t => {
	const f = await c4SystemFixture(t);
	const taskId = f.overview.id, proposalId = 'c4-overview';
	await f.tool('specsplice_task_update', f.update(taskId, 'running'));
	await f.tool('specsplice_model_propose', f.proposal(taskId, proposalId, f.overviewCommands(), f.evidenceIds));
	const preview = await f.call('specsplice_view_preview', { proposalId });
	assert.deepEqual(preview.diagnostics, []);
	const saved = await readExplorationSession(f.root, f.opened.sessionId);
	const view = saved.proposals[0].patch.find(change => change.collection === 'views')!.value as { nodes: { x: number }[] };
	view.nodes[0].x += 10;
	await writeFile(join(f.root, '.ordito', 'exploration', saved.id + '.json'), JSON.stringify(saved));
	const current = await f.request({ action: 'status' });
	assert.equal(current.semanticRevision, preview.semanticRevision);
	const snapshot = join(f.root, '.ordito', 'imports', (await active(f.root))!);
	const checkpoint = { phase: 'diagrams' as const, nextTaskId: taskId, toolCalls: saved.usage.toolCalls, readBytes: saved.usage.readBytes };
	const request = { sessionId: saved.id, action: 'tool' as const, tool: 'specsplice_task_update', arguments: { id: taskId, proposalId }, checkpoint, turnId: 'diagram-mcp' };
	const ready = (result) => executeDiagramExploration(snapshot, request, undefined, { semanticRevision: result.semanticRevision, indexRevision: result.indexRevision, views: result.data.views.map(entry => entry.view) });
	assert.equal((await ready(preview)).diagnostics[0].code, 'diagramPreviewChanged');
	assert.equal((await f.request({ action: 'status' })).data.tasks[0].status, 'running');
	const fresh = await f.call('specsplice_view_preview', { proposalId });
	assert.equal(fresh.data.views[0].view.nodes[0].x, view.nodes[0].x);
	assert.deepEqual((await ready(fresh)).data, { checkpointComplete: true, phase: 'diagrams', nextTaskId: f.detail.id });
});

test('ordinary descriptive C4 tasks validate scope and architecture before accepting ready drafts', async t => {
	const f = await c4SystemFixture(t);
	await f.tool('specsplice_task_update', f.update(f.overview.id, 'running'));
	const unscoped = await f.call('specsplice_model_propose', f.proposal(f.overview.id, 'unscoped-overview', f.overviewCommands(false), f.evidenceIds));
	assert.equal(unscoped.diagnostics[0].code, 'mandatoryC4ScopeRequired');
	const withoutContext = f.overviewCommands().map(command => {
		if (command.kind !== 'view') { return command; }
		const { contextIds, ...rest } = command as ReturnType<typeof f.view>;
		return rest;
	});
	assert.equal((await f.call('specsplice_model_propose', f.proposal(f.overview.id, 'implicit-context', withoutContext, f.evidenceIds))).diagnostics[0].code, 'mandatoryC4ScopeRequired');
	const unowned = await f.call('specsplice_model_propose', f.proposal(f.overview.id, 'unowned-overview', f.overviewCommands(true, false), f.evidenceIds));
	assert.match(unowned.diagnostics[0].code, /^mandatoryC4DiagramIncomplete:.*mandatoryC4ArchitectureMissing/);
	const pending = await readExplorationSession(f.root, f.opened.sessionId);
	assert.deepEqual([pending.tasks[0].status, pending.tasks[0].proposalId, pending.proposals.length], ['running', undefined, 0]);
	const parent = await f.finish(f.overview.id, 'valid-overview', f.overviewCommands());
	const apiId = parent.aliases['@api'];
	await f.tool('specsplice_task_update', f.update(f.detail.id, 'running'));
	const unownedModule = await f.call('specsplice_model_propose', f.proposal(f.detail.id, 'unowned-components', f.detailCommands(apiId, false), f.evidenceIds));
	assert.match(unownedModule.diagnostics[0].code, /^mandatoryC4DiagramIncomplete:.*mandatoryC4ArchitectureMissing/);
	await f.finish(f.detail.id, 'valid-components', f.detailCommands(apiId));
	const status = (await f.request({ action: 'status' })).data;
	assert.deepEqual([status.nextTaskId, status.tasks.map(task => task.status), status.plan.items.filter(item => item.requiredC4)], [f.unrelated.id, ['ready', 'ready', 'queued'], []]);
});

test('running legacy C4 checkpoint directs a previewed but invalid linked draft to repair', async t => {
	const f = await c4SystemFixture(t);
	await f.tool('specsplice_task_update', f.update(f.overview.id, 'running'));
	const draft = await f.tool('specsplice_model_propose', f.proposal(f.overview.id, 'interrupted-overview', f.overviewCommands(), f.evidenceIds));
	await f.tool('specsplice_view_preview', { proposalId: draft.proposalId });
	const sessionFile = join(f.root, '.ordito', 'exploration', f.opened.sessionId + '.json');
	const session = await readExplorationSession(f.root, f.opened.sessionId);
	const oldProposal = session.proposals.find(proposal => proposal.id === draft.proposalId)!;
	// v0.3.1 could prepare and preview C4 drafts without the required descriptive scope.
	const view = oldProposal.patch.find(patch => patch.id === draft.aliases['@view'])!.value as { subjectId?: string; contextIds?: string[] };
	delete view.subjectId;
	delete view.contextIds;
	oldProposal.patch = oldProposal.patch.filter(patch => patch.id !== draft.aliases['@api-owner']);
	await writeFile(sessionFile, JSON.stringify(session));
	const resumed = await f.request({ action: 'open' });
	const checkpoint = { phase: resumed.data.phase, nextTaskId: resumed.data.nextTaskId, toolCalls: resumed.data.usage.toolCalls, readBytes: resumed.data.usage.readBytes };
	const call = (tool: string, args: object = {}) => f.request({ action: 'tool', tool, arguments: args, checkpoint, turnId: 'resume-interrupted-c4' });
	const inspected = await call('specsplice_project_inspect');
	const { task, requiredAction } = inspected.data.exploration;
	assert.deepEqual([inspected.diagnostics, task.status, task.proposalId, task.previewedProposalId, requiredAction.tool, requiredAction.proposalId, requiredAction.validationFailure], [[], 'running', draft.proposalId, draft.proposalId, 'specsplice_model_propose', draft.proposalId, 'mandatoryC4ScopeRequired']);
	assert.equal((await call('specsplice_task_update', f.update(f.overview.id, 'ready', draft.proposalId))).diagnostics[0].code, 'mandatoryC4ScopeRequired');
	const repaired = await call('specsplice_model_propose', {
		...f.proposal(f.overview.id, 'repaired-interrupted-overview', f.overviewCommands(), f.evidenceIds, draft.proposalId), baseSemanticRevision: inspected.semanticRevision
	});
	assert.deepEqual([repaired.diagnostics, repaired.data.status, repaired.data.aliases], [[], 'ready', draft.aliases]);
	assert.deepEqual((await call('specsplice_view_preview', { proposalId: repaired.data.proposalId })).diagnostics, []);
	const advanced = await call('specsplice_task_update', f.update(f.overview.id, 'ready', repaired.data.proposalId));
	assert.deepEqual([advanced.diagnostics, advanced.data], [[], { checkpointComplete: true, phase: 'diagrams', nextTaskId: f.detail.id }]);
});

test('saved legacy C4 coverage repair reuses the existing view and preserves completed diagram checkpoints', async t => {
	const f = await c4SystemFixture(t);
	await f.tool('specsplice_task_update', f.update(f.overview.id, 'running'));
	const parent = await f.finish(f.overview.id, 'legacy-overview', f.overviewCommands());
	const { '@system': systemId, '@api': apiId, '@view': overviewViewId } = parent.aliases;
	await f.tool('specsplice_task_update', f.update(f.detail.id, 'running'));
	const detail = await f.finish(f.detail.id, 'legacy-components', f.detailCommands(apiId));
	await f.tool('specsplice_task_update', f.update(f.unrelated.id, 'running'));
	const unrelated = await f.finish(f.unrelated.id, 'legacy-runtime', [f.element('@resource', { kind: 'resource', name: 'Other Runtime Resource' }), f.view(f.unrelated, '@view', ['@resource'])]);
	const sessionFile = join(f.root, '.ordito', 'exploration', f.opened.sessionId + '.json');
	const session = await readExplorationSession(f.root, f.opened.sessionId);
	// Reproduce the v0.3.1 journal: visually valid drafts with a system not marked governed
	// and a container not linked to the system. Neither later draft reads the system or ownership.
	const parentProposal = session.proposals.find(proposal => proposal.id === 'legacy-overview')!;
	delete (parentProposal.patch.find(patch => patch.collection === 'elements' && patch.id === systemId)!.value as { scope?: string }).scope;
	parentProposal.patch = parentProposal.patch.filter(patch => patch.id !== parent.aliases['@api-owner']);
	const repair = { ...f.overview, id: 'required-c4-' + contentHash('c4Container:architecture'), name: 'purchase-project Containers', intent: 'Complete the mandatory C4 architecture', requiredC4: true as const };
	const redundant = { ...f.plan('required-c4-' + contentHash('c4Component:' + apiId), f.detail.name), viewKind: 'c4Component' as const, intent: 'Complete the mandatory C4 components', requiredC4: true as const, requiredC4SubjectId: apiId };
	session.plan!.items.push(repair, redundant);
	session.plan!.revision = contentHash(canonicalJson(session.plan!.items));
	session.tasks.push({ ...f.update(repair.id, 'running'), intent: repair.intent }, { ...f.update(redundant.id, 'queued'), intent: redundant.intent });
	await writeFile(sessionFile, JSON.stringify(session));

	const reopened = await f.request({ action: 'open' });
	const task = reopened.data.plan.items.find(item => item.id === repair.id);
	assert.deepEqual([reopened.data.phase, reopened.data.nextTaskId, task.name, task.requiredC4ViewId, reopened.data.tasks.slice(0, 3).map(task => task.status)], ['diagrams', repair.id, f.overview.name, overviewViewId, ['ready', 'ready', 'ready']]);
	const checkpoint = { phase: reopened.data.phase, nextTaskId: repair.id, toolCalls: reopened.data.usage.toolCalls, readBytes: reopened.data.usage.readBytes };
	const call = (tool: string, args: object = {}) => f.request({ action: 'tool', tool, arguments: args, checkpoint, turnId: 'recover-legacy-c4' });
	const inspected = await call('specsplice_project_inspect');
	assert.deepEqual(inspected.diagnostics, []);
	assert.deepEqual([inspected.data.exploration.task.id, inspected.data.exploration.requiredAction.tool], [repair.id, 'specsplice_model_propose']);
	const previousPreview = await call('specsplice_view_preview', { proposalId: 'legacy-overview' });
	assert.deepEqual([previousPreview.diagnostics, previousPreview.data.checkpoint.countsForActiveTask, previousPreview.data.checkpoint.tool], [[], false, 'specsplice_model_propose']);
	const wrongReceipt = await call('specsplice_task_update', f.update(repair.id, 'ready', 'legacy-overview'));
	assert.equal(wrongReceipt.diagnostics[0].code, 'plannedProposalNotReady');
	assert.match((wrongReceipt.diagnostics[0] as { action: string }).action, /fresh specsplice_model_propose/);
	const afterRejection = await readExplorationSession(f.root, f.opened.sessionId);
	const current = afterRejection.tasks.find(task => task.id === repair.id)!;
	assert.deepEqual([current.status, current.proposalId, current.previewedProposalId], ['running', undefined, undefined]);

	const repairCommands = (viewId: string) => [f.element(systemId, { kind: 'system', name: 'Purchase System', scope: 'governed' }), f.ownership('@restoredOwner', systemId, apiId), f.view(task, viewId, [systemId, apiId], systemId)];
	const proposeRepair = (proposalId: string, viewId: string) => call('specsplice_model_propose', {
		taskId: repair.id, proposalId, baseSemanticRevision: inspected.semanticRevision, readEvidenceIds: f.evidenceIds, readObjectIds: [], queryIds: [], commands: repairCommands(viewId)
	});
	assert.equal((await proposeRepair('duplicate-overview', '@duplicate')).diagnostics[0].code, 'mandatoryC4ViewMismatch');
	const repaired = await proposeRepair('repaired-overview', overviewViewId);
	assert.deepEqual([repaired.diagnostics, repaired.data.status], [[], 'ready']);
	const preview = await call('specsplice_view_preview', { proposalId: 'repaired-overview' });
	assert.deepEqual([preview.diagnostics, preview.data.views.map(view => view.view.id)], [[], [overviewViewId]]);
	const advanced = await call('specsplice_task_update', f.update(repair.id, 'ready', 'repaired-overview'));
	assert.deepEqual([advanced.diagnostics, advanced.data], [[], { checkpointComplete: true, phase: 'audit' }]);
	const resumed = await f.request({ action: 'open' });
	assert.deepEqual(resumed.data.tasks.map(task => [task.id, task.status, task.proposalId]), [
		[f.overview.id, 'ready', 'legacy-overview'], [f.detail.id, 'ready', 'legacy-components'], [f.unrelated.id, 'ready', 'legacy-runtime'], [repair.id, 'ready', 'repaired-overview'], [redundant.id, 'cancelled', undefined]
	]);
	assert.ok(!resumed.data.batch.blockers.some(blocker => blocker.startsWith('mandatoryC4')));
	const review = await f.request({ action: 'review' });
	assert.deepEqual(review.data.proposal.views.map(view => view.id).sort(), [overviewViewId, detail.aliases['@view'], unrelated.aliases['@view']].sort());
	assert.deepEqual(review.data.proposal.views.find(view => view.id === overviewViewId).nodes, parentProposal.patch.find(patch => patch.id === overviewViewId)!.value.nodes);

	// Finish the independent audit and publish all three canonical views in one transaction.
	const auditCheckpoint = { phase: 'audit', toolCalls: resumed.data.usage.toolCalls, readBytes: resumed.data.usage.readBytes };
	const audit = async (tool: string, args: object = {}) => {
		const result = await f.request({ action: 'tool', tool, arguments: args, checkpoint: auditCheckpoint, turnId: 'audit-repaired-c4' });
		assert.deepEqual(result.diagnostics, []);
		return result.data;
	};
	const inventory = await audit('specsplice_audit_inventory');
	for (const { id: viewId } of inventory.views) { await audit('specsplice_audit_diagram', { viewId }); }
	for (const { file, revision } of inventory.files.items) { await audit('specsplice_source_read', { file, revision }); }
	await audit('specsplice_audit_reuse');
	await audit('specsplice_audit_submit', { summary: 'Architecture scope and canonical views verified', findings: [] });
	const ready = await f.request({ action: 'review' });
	assert.equal(ready.data.proposal.status, 'ready');
	const published = await f.request({ action: 'publishAll', reviewId: ready.data.reviewId });
	const model = JSON.parse(await readFile(join(published.data.snapshot, 'model.ordito.json'), 'utf8'));
	assert.deepEqual(model.views.map(view => view.id).sort(), [overviewViewId, detail.aliases['@view'], unrelated.aliases['@view']].sort());
	assert.deepEqual(model.semantics.elements.find(element => element.id === systemId).scope, 'governed');
	assert.ok(model.foundation.ownership.some(owner => owner.ownerId === systemId && owner.elementId === apiId && owner.role === 'architecture'));
});

test('a C4 detail checkpoint resumes from the staged container overview and repairs the scope without duplicating identities', async t => {
	const f = await featureFixture(t, { architecture: 'empty' });
	const evidenceIds = f.purchase.evidenceIds;
	await f.tool('specsplice_feature_catalog', { features: [f.purchase] });
	const overview = { ...f.plan('containers', 'Purchase system containers'), viewKind: 'c4Container' };
	const detail = { ...f.plan('components', 'Purchase API components', [overview.id]), viewKind: 'c4Component', parentId: overview.id };
	await f.tool('specsplice_diagram_plan', { items: [overview, detail] });
	const checkpointTools = async (turnId: string) => {
		const { data } = await f.request({ action: 'status' });
		const { phase, nextFeatureId, nextTaskId, nextFindingId, usage: { toolCalls, readBytes } } = data;
		const checkpoint = { phase, nextFeatureId, nextTaskId, nextFindingId, toolCalls, readBytes };
		return async (tool: string, args: object = {}) => {
			const result = await f.request({ action: 'tool', tool, arguments: args, checkpoint, turnId });
			assert.deepEqual(result.diagnostics, []);
			return result;
		};
	};
	const element = (ref: string, kind: string, name: string, scope?: string) => ({ kind: 'element', ref, element: { kind, name, ...(scope ? { scope } : {}) }, evidenceIds });
	const ownership = (ref: string, ownerId: string, elementId: string) => ({ kind: 'ownership', ref, ownerId, elementId, role: 'architecture' });
	const first = await checkpointTools('c4-overview');
	const started = await first('specsplice_task_update', f.update(overview.id, 'running'));
	const parent = await first('specsplice_model_propose', {
		proposalId: 'c4-containers', taskId: overview.id, baseSemanticRevision: started.semanticRevision, readEvidenceIds: evidenceIds, readObjectIds: [], queryIds: [],
		commands: [
			element('@system', 'system', 'Purchase system', 'governed'),
			{ ...element('@api', 'container', 'Purchase API'), element: { kind: 'container', name: 'Purchase API', runtimeKind: 'service' } },
			element('@store', 'dataStore', 'Logical purchase data'),
			ownership('@api-owner', '@system', '@api'),
			ownership('@store-owner', '@system', '@store'),
			{ kind: 'view', ref: '@view', name: overview.name, viewKind: overview.viewKind, intent: overview.intent, elementIds: ['@system', '@api', '@store'], relationIds: [], subjectId: '@system', contextIds: [] },
		]
	});
	assert.equal(parent.data.status, 'ready');
	const { '@api': api, '@store': store, '@system': system, '@view': parentView } = parent.data.aliases;
	await first('specsplice_view_preview', { proposalId: 'c4-containers' });
	assert.deepEqual((await first('specsplice_task_update', f.update(overview.id, 'ready', 'c4-containers'))).data, { checkpointComplete: true, phase: 'diagrams', nextTaskId: detail.id });

	// A fresh provider turn can resolve the parent and its canonical subject candidates from the persisted draft.
	const reopened = await f.request({ action: 'open' });
	assert.equal(reopened.data.nextTaskId, detail.id);
	const second = await checkpointTools('c4-detail');
	const inspected = await second('specsplice_project_inspect');
	assert.deepEqual(inspected.data.proposalGuide.commandExample, { kind: 'ownership', ref: '@owns', ownerId: '<canonical subject ID>', elementId: '<owned element ID>', role: 'architecture' });
	assert.deepEqual(inspected.data.exploration.prerequisites, [{
		taskId: overview.id, status: 'ready', proposalId: 'c4-containers',
		views: [{ id: parentView, name: overview.name, kind: overview.viewKind, subjectId: system, elementIds: [system, api, store] }]
	}]);
	const checked = await second('specsplice_model_query_batch', { queries: [{ collection: 'elements', id: api }, { collection: 'elements', id: store }] });
	assert.deepEqual(checked.data.results.map(result => result.items[0].kind), ['container', 'dataStore']);
	const running = await second('specsplice_task_update', f.update(detail.id, 'running'));
	const childCommands = (ownerId: string) => [
		element('@component', 'component', 'Purchase service'),
		ownership('@component-owner', ownerId, '@component'),
		{ kind: 'relation', ref: '@reserve', relation: { kind: 'dependency', from: '@component', to: store, name: 'Reserves stock' }, evidenceIds },
	];
	const view = (subjectId: string, contextId: string) => ({ kind: 'view', ref: '@detail', name: detail.name, viewKind: detail.viewKind, intent: detail.intent, elementIds: [subjectId, '@component', contextId], relationIds: ['@reserve'], subjectId, contextIds: [contextId] });
	const invalid = await second('specsplice_model_propose', {
		proposalId: 'c4-detail-invalid', taskId: detail.id, baseSemanticRevision: running.semanticRevision, readEvidenceIds: evidenceIds, readObjectIds: [api, store], queryIds: [],
		commands: [...childCommands(store), view(store, api)]
	});
	assert.equal(invalid.data.status, 'invalid');
	assert.ok(invalid.data.diagnostics.some(diagnostic => diagnostic.code === 'ownership' && diagnostic.args.includes('invalidOwner')));
	const repaired = await second('specsplice_model_propose', {
		proposalId: 'c4-detail-repaired', taskId: detail.id, supersedes: 'c4-detail-invalid', baseSemanticRevision: invalid.semanticRevision, readEvidenceIds: evidenceIds, readObjectIds: [api, store], queryIds: [],
		commands: [...childCommands(api), view(api, store)]
	});
	assert.equal(repaired.data.status, 'ready');
	assert.deepEqual(repaired.data.aliases, invalid.data.aliases);
	const preview = await second('specsplice_view_preview', { proposalId: 'c4-detail-repaired' });
	assert.deepEqual([preview.data.views[0].readiness.reviewable, preview.data.views[0].view.subjectId, preview.data.views[0].view.contextIds], [true, api, [store]]);
	assert.deepEqual((await second('specsplice_task_update', f.update(detail.id, 'ready', 'c4-detail-repaired'))).data, { checkpointComplete: true, phase: 'planning', nextFeatureId: f.purchase.id });
	const session = await readExplorationSession(f.root, f.opened.sessionId);
	assert.deepEqual(session.tasks.map(task => [task.id, task.status]), [[overview.id, 'ready'], [detail.id, 'ready']]);
	const staged = await f.tool('specsplice_model_query', { collection: 'elements' });
	assert.deepEqual(staged.items.map(item => item.id).sort(), [system, api, store, repaired.data.aliases['@component']].sort());
});

test('feature diagrams share stable identities and all audit findings are repaired before publication', async t => {
	const f = await featureFixture(t);
	const initial = await active(f.root);
	const checkpointTools = async (turnId: string) => {
		const { data } = await f.request({ action: 'status' });
		const { phase, nextFeatureId, nextTaskId, nextFindingId, usage: { toolCalls, readBytes } } = data;
		const checkpoint = { phase, nextFeatureId, nextTaskId, nextFindingId, toolCalls, readBytes };
		return (tool: string, args: object = {}) => f.request({ action: 'tool', tool, arguments: args, checkpoint, turnId });
	};
	assert.equal(f.opened.data.phase, 'discovery');
	const badEvidence = await f.call('specsplice_feature_catalog', { features: [{ ...f.purchase, evidenceIds: ['fabricated'] }] });
	assert.equal(badEvidence.diagnostics[0].code, 'missingEvidence');
	const catalog = await f.tool('specsplice_feature_catalog', { features: [f.returns, f.purchase] });
	assert.deepEqual(catalog.featureCatalog.features.map(feature => feature.id), ['purchase', 'returns']);
	await f.tool('specsplice_diagram_plan', { items: [], gaps: ['Use focused feature views for this repository'] });
	const purchase = f.plan('purchase-overview', 'Purchase Overview'), stock = f.plan('stock-detail', 'Stock Details', [purchase.id]), returns = f.plan('returns-overview', 'Returns Overview', [purchase.id]);
	const rejectedPlan = await f.call('specsplice_diagram_plan', { featureId: 'returns', items: [returns] });
	assert.equal(rejectedPlan.diagnostics[0].code, 'featurePlanOutOfOrder:purchase');
	await f.tool('specsplice_diagram_plan', { featureId: 'purchase', items: [stock, purchase] });
	assert.equal((await f.call('specsplice_task_update', f.update(stock.id, 'running'))).diagnostics[0].code, 'diagramTaskOutOfOrder:purchase-overview');
	const first = f.proposal(purchase.id, 'purchase-first', f.commands(purchase, f.purchase), f.purchase.evidenceIds);
	assert.equal((await f.call('specsplice_model_propose', first)).diagnostics[0].code, 'diagramTaskNotActive:purchase-overview');
	await f.tool('specsplice_task_update', f.update(purchase.id, 'running'));
	const proposal = await f.tool('specsplice_model_propose', first);
	assert.equal((await f.call('specsplice_task_update', f.update(purchase.id, 'ready', first.proposalId))).diagnostics[0].code, 'plannedProposalNotPreviewed');
	await f.tool('specsplice_view_preview', { proposalId: first.proposalId });
	await f.tool('specsplice_task_update', f.update(purchase.id, 'ready', first.proposalId));
	const reopened = await f.request({ action: 'open' });
	assert.deepEqual([reopened.data.nextTaskId, reopened.data.featureCatalog.features[0].elementId], [stock.id, proposal.aliases['@feature']]);
	const queries = [
		{ collection: 'elements', match: { name: 'Inventory', kind: 'resource', evidenceIds: f.purchase.evidenceIds } },
		{ collection: 'views', id: proposal.aliases['@view'] },
		{ collection: 'tasks', limit: 1 },
		{ collection: 'evidence', id: f.purchase.evidenceIds[0] }
	];
	const separate = [];
	for (const query of queries) { separate.push(await f.tool('specsplice_model_query', query)); }
	assert.equal(separate[0].candidates[0].id, proposal.aliases['@store']);
	const afterSeparate = (await f.request({ action: 'status' })).data;
	const lookupBatch = await checkpointTools('batch-lookup');
	const batch = await lookupBatch('specsplice_model_query_batch', { queries });
	const afterBatch = (await f.request({ action: 'status' })).data;
	assert.deepEqual([batch.diagnostics, batch.data.results], [[], separate]);
	assert.deepEqual([afterSeparate.usage.toolCalls - reopened.data.usage.toolCalls, afterBatch.usage.toolCalls - afterSeparate.usage.toolCalls, afterBatch.toolActivity.at(-1).tool], [4, 1, 'specsplice_model_query_batch']);
	assert.equal((await lookupBatch('specsplice_model_query_batch', { queries: [] })).diagnostics[0].code, 'modelQueryBatchEmpty');
	assert.equal((await lookupBatch('specsplice_model_query_batch', { queries: Array(9).fill(queries[0]) })).diagnostics[0].code, 'invalidToolArguments');
	await f.tool('specsplice_model_propose', first);
	assert.equal((await f.request({ action: 'status' })).data.nextTaskId, stock.id);
	await f.tool('specsplice_task_update', f.update(stock.id, 'running'));
	const stockProposal = await f.tool('specsplice_model_propose', f.proposal(stock.id, 'stock-first', f.commands(stock, f.purchase, proposal.aliases['@feature'], proposal.aliases['@store']), f.purchase.evidenceIds));
	await f.tool('specsplice_view_preview', { proposalId: 'stock-first' });
	await f.tool('specsplice_task_update', f.update(stock.id, 'ready', 'stock-first'));
	await f.tool('specsplice_diagram_plan', { featureId: 'returns', items: [returns] });
	assert.equal((await (await checkpointTools('generate-returns'))('specsplice_audit_submit', { summary: 'Nothing to improve', findings: [] })).diagnostics[0].code, 'toolOutsideDiagramCheckpoint');
	await f.tool('specsplice_task_update', f.update(returns.id, 'running'));
	const wrong = f.proposal(returns.id, 'returns-wrong', f.commands(returns, f.returns, proposal.aliases['@feature'], proposal.aliases['@store']), f.returns.evidenceIds);
	assert.equal((await f.call('specsplice_model_propose', wrong)).diagnostics[0].code, 'featureElementMismatch:returns');
	const returnProposal = await f.tool('specsplice_model_propose', f.proposal(returns.id, 'returns-first', f.commands(returns, f.returns, '@feature', proposal.aliases['@store']), f.returns.evidenceIds));
	await f.tool('specsplice_view_preview', { proposalId: 'returns-first' });
	await f.tool('specsplice_task_update', f.update(returns.id, 'ready', 'returns-first'));
	const pending = await f.request({ action: 'review' });
	assert.deepEqual([pending.data.phase, pending.data.proposal.status], ['audit', 'invalid']);
	await assert.rejects(f.request({ action: 'publishAll', reviewId: pending.data.reviewId }), /projectNotReady/);

	const storeId = proposal.aliases['@store'], purchaseViewId = proposal.aliases['@view'], stockViewId = stockProposal.aliases['@view'], returnsViewId = returnProposal.aliases['@view'];
	const summary = 'The diagrams share the store. Its scope and the lifecycle across features need to be made explicit.';
	const findings = [
		{ id: 'shared-store', category: 'improvement', summary: 'The store label omits its shared role.', recommendation: 'Name the existing store Shared Inventory.', viewIds: [purchaseViewId, returnsViewId], evidenceIds: [...f.purchase.evidenceIds, ...f.returns.evidenceIds] },
		{ id: 'shared-lifecycle', category: 'missing', summary: 'There is no shared view for the two inventory operations.', recommendation: 'Add a view connecting reserving and releasing through the existing inventory.', viewIds: [purchaseViewId, returnsViewId], evidenceIds: [...f.purchase.evidenceIds, ...f.returns.evidenceIds] },
	];
	const firstAuditor = await checkpointTools('independent-audit');
	assert.equal((await firstAuditor('specsplice_model_propose', first)).diagnostics[0].code, 'toolOutsideDiagramCheckpoint');
	assert.equal((await firstAuditor('specsplice_model_query_batch', { queries })).diagnostics[0].code, 'toolOutsideDiagramCheckpoint');
	assert.equal((await firstAuditor('specsplice_audit_submit', { summary: 'No issues found.', findings: [] })).diagnostics[0].code, 'diagramAuditInspectionIncomplete');
	assert.equal((await f.request({ action: 'status' })).data.phase, 'audit');
	const firstPage = await firstAuditor('specsplice_audit_diagram', { viewId: purchaseViewId, limit: 1 });
	assert.deepEqual(firstPage.diagnostics, []);
	assert.ok(firstPage.data.objects.nextCursor);
	const firstProgress = (await f.request({ action: 'status' })).data.auditProgress;
	assert.deepEqual([firstProgress.milestone, firstProgress.partialViews], [1, [{ viewId: purchaseViewId, cursor: firstPage.data.objects.nextCursor }]]);
	const audit = await checkpointTools('resume-audit');
	const lastPageCursor = firstPage.data.objects.nextCursor.replace(/:\d+$/, ':' + (firstPage.data.objects.total - 1));
	assert.notEqual(lastPageCursor, firstPage.data.objects.nextCursor);
	const skippedPage = await audit('specsplice_audit_diagram', { viewId: purchaseViewId, cursor: lastPageCursor, limit: 1 });
	assert.equal(skippedPage.data.objects.nextCursor, null);
	assert.deepEqual((await f.request({ action: 'status' })).data.auditProgress, firstProgress, 'skipping uninspected pages must not advance coverage');
	const secondPage = await audit('specsplice_audit_diagram', { viewId: purchaseViewId, cursor: firstPage.data.objects.nextCursor, limit: 1 });
	assert.ok(secondPage.data.objects.nextCursor);
	const secondProgress = (await f.request({ action: 'status' })).data.auditProgress;
	assert.ok(secondProgress.milestone > firstProgress.milestone);
	await audit('specsplice_audit_diagram', { viewId: purchaseViewId, limit: 1 });
	assert.deepEqual((await f.request({ action: 'status' })).data.auditProgress, secondProgress, 're-reading an earlier page must not advance or rewind the checkpoint');
	const partialReport = { summary: 'The purchase diagram uses a shared store.', findings: [findings[0]] };
	const partialSubmission = await audit('specsplice_audit_submit', { ...partialReport, complete: false });
	assert.deepEqual([partialSubmission.diagnostics, partialSubmission.data.partialReport, partialSubmission.data.checkpointComplete], [[], partialReport, undefined]);
	assert.equal((await f.request({ action: 'open' })).data.phase, 'audit');
	assert.equal((await audit('specsplice_audit_submit', { summary, findings: [] })).diagnostics[0].code, 'diagramAuditInspectionIncomplete');
	assert.deepEqual((await audit('specsplice_audit_inventory')).data.partialReport, partialReport);
	const beforeRepeatedPartial = (await f.request({ action: 'status' })).data.auditProgress;
	await audit('specsplice_audit_submit', { ...partialReport, complete: false });
	assert.deepEqual((await f.request({ action: 'status' })).data.auditProgress, beforeRepeatedPartial, 'saving the same finding twice is not another milestone');
	const inspectDiagram = async (viewId: string, name: string, cursor: string | null = null) => {
		do {
			const diagram = await audit('specsplice_audit_diagram', { viewId, ...(cursor ? { cursor } : {}) });
			assert.deepEqual([diagram.diagnostics, diagram.data.view.id, diagram.data.view.name], [[], viewId, name]);
			cursor = diagram.data.objects.nextCursor;
		} while (cursor);
	};
	const inventory = await audit('specsplice_audit_inventory');
	assert.deepEqual(inventory.diagnostics, []);
	assert.deepEqual(inventory.data.views.map(view => view.id).sort(), [...baselineViewIds, purchaseViewId, stockViewId, returnsViewId].sort());
	assert.deepEqual(inventory.data.inspection.remainingViewIds.sort(), [purchaseViewId, stockViewId, returnsViewId].sort());
	assert.deepEqual(inventory.data.inspection.partialViews, [{ viewId: purchaseViewId, cursor: secondPage.data.objects.nextCursor }]);
	assert.deepEqual(inventory.data.partialReport, partialReport);
	await inspectDiagram(purchaseViewId, purchase.name, secondPage.data.objects.nextCursor);
	assert.deepEqual((await audit('specsplice_audit_inventory')).data.inspection.remainingViewIds.sort(), [stockViewId, returnsViewId].sort());
	for (const { id: viewId, name } of inventory.data.views.filter(view => view.id !== purchaseViewId)) {
		await inspectDiagram(viewId, name);
	}
	for (const { file, revision } of inventory.data.files.items) {
		const beforeRead = (await f.request({ action: 'status' })).data.auditProgress.milestone;
		assert.deepEqual((await audit('specsplice_source_read', { file, revision })).diagnostics, []);
		const afterRead = (await f.request({ action: 'status' })).data.auditProgress;
		assert.ok(afterRead.milestone > beforeRead);
		assert.deepEqual((await audit('specsplice_source_read', { file, revision })).diagnostics, []);
		assert.deepEqual((await f.request({ action: 'status' })).data.auditProgress, afterRead, 'repeated source reads do not advance durable review progress');
	}
	let reusePage = await audit('specsplice_audit_reuse', { limit: 1 });
	assert.deepEqual(reusePage.diagnostics, []);
	assert.ok(reusePage.data.objects.nextCursor);
	assert.equal((await audit('specsplice_audit_inventory')).data.inspection.reuseInspected, false);
	const identities = [...reusePage.data.objects.items];
	while (reusePage.data.objects.nextCursor) {
		reusePage = await audit('specsplice_audit_reuse', { cursor: reusePage.data.objects.nextCursor });
		assert.deepEqual(reusePage.diagnostics, []);
		identities.push(...reusePage.data.objects.items);
	}
	assert.deepEqual(identities.find(object => object.id === storeId).viewIds.sort(), [purchaseViewId, stockViewId, returnsViewId].sort());

	const completedProgress = (await f.request({ action: 'status' })).data.auditProgress;
	assert.deepEqual([completedProgress.remainingViewIds, completedProgress.sourceInspected, completedProgress.reuseInspected], [[], true, true]);
	const sessionFile = join(f.root, '.ordito', 'exploration', f.opened.sessionId + '.json');
	const partiallyAuditedSession = await readFile(sessionFile, 'utf8');
	const changedDraft = JSON.parse(partiallyAuditedSession);
	changedDraft.proposals.find(proposal => proposal.id === 'stock-first').patch.find(patch => patch.id === stockViewId).value.spec.intent = 'Changed the scope under audit';
	try {
		await writeFile(sessionFile, JSON.stringify(changedDraft));
		assert.equal((await f.request({ action: 'status' })).data.auditProgress, undefined);
		const changedProgress = (await f.request({ action: 'open' })).data.auditProgress;
		assert.notEqual(changedProgress.revision, completedProgress.revision);
		assert.deepEqual([changedProgress.milestone, changedProgress.sourceInspected, changedProgress.reuseInspected], [0, false, false]);
		const changedAudit = await checkpointTools('changed-audit');
		assert.equal((await changedAudit('specsplice_audit_inventory')).data.partialReport, undefined);
		assert.equal((await changedAudit('specsplice_audit_submit', { summary, findings: [] })).diagnostics[0].code, 'diagramAuditInspectionIncomplete');
	} finally {
		await writeFile(sessionFile, partiallyAuditedSession);
	}
	assert.equal((await audit('specsplice_audit_submit', { summary, findings: [{ ...findings[0], evidenceIds: ['fabricated'] }] })).diagnostics[0].code, 'missingEvidence');
	const audited = await audit('specsplice_audit_submit', { summary, findings: [findings[1]] });
	assert.deepEqual([audited.diagnostics, audited.data.checkpointComplete], [[], true]);
	const reopenedAudit = await f.request({ action: 'open' });
	assert.deepEqual([reopenedAudit.data.phase, reopenedAudit.data.nextFindingId, reopenedAudit.data.auditReport], ['repair', findings[0].id, { summary, findings }]);
	const repairStore = await checkpointTools('repair-store');
	const invalidRepair = await repairStore('specsplice_audit_repair', {
		findingId: findings[0].id, resolution: 'Rename the store.', proposals: [{ proposalId: 'audit-invalid', baseSemanticRevision: reopenedAudit.semanticRevision, readEvidenceIds: [], queryIds: [], commands: [
			{ kind: 'element', ref: storeId, evidenceIds: findings[0].evidenceIds },
		] }],
	});
	assert.deepEqual(invalidRepair.diagnostics.map(diagnostic => {
		const { field, keyword, details } = diagnostic as { field: string; keyword: string; details: object };
		return { field, keyword, details };
	}), [{ field: '/proposals/0/commands/0', keyword: 'required', details: { missingProperty: 'element' } }]);
	const unrelatedRepair = await repairStore('specsplice_audit_repair', {
		findingId: findings[0].id, resolution: 'Changed the stock diagram intent.', proposals: [{ proposalId: 'audit-unrelated-stock', baseSemanticRevision: reopenedAudit.semanticRevision, readEvidenceIds: findings[0].evidenceIds, queryIds: [], commands: [
			{ kind: 'view', ref: stockViewId, name: stock.name, viewKind: stock.viewKind, intent: 'Describe available stock', elementIds: [storeId], relationIds: [] },
		] }, { proposalId: 'audit-resave-purchase', baseSemanticRevision: reopenedAudit.semanticRevision, readEvidenceIds: findings[0].evidenceIds, queryIds: [], commands: [
			{ kind: 'view', ref: purchaseViewId, name: purchase.name, viewKind: purchase.viewKind, intent: purchase.intent, elementIds: [storeId], relationIds: [] },
		] }],
	});
	assert.equal(unrelatedRepair.diagnostics[0].code, 'diagramAuditCorrectionUnrelated');
	const incompleteC4Repair = await repairStore('specsplice_audit_repair', {
		findingId: findings[0].id, resolution: 'Declare an additional internal module.', proposals: [{ proposalId: 'audit-missing-c4-content', baseSemanticRevision: reopenedAudit.semanticRevision, readEvidenceIds: findings[0].evidenceIds, queryIds: [], commands: [
			{ kind: 'element', ref: '@newModule', element: { kind: 'component', name: 'Discovered Module' }, evidenceIds: findings[0].evidenceIds },
			{ kind: 'ownership', ref: '@ownsModule', elementId: '@newModule', ownerId: 'architecture.container', role: 'architecture' }
		] }]
	});
	assert.equal(incompleteC4Repair.diagnostics[0].code, 'mandatoryC4AuditRepairIncomplete');
	const storeRepair = (name: string) => repairStore('specsplice_audit_repair', {
		findingId: findings[0].id, resolution: 'Renamed the existing store while retaining its identity.', proposals: [{ proposalId: 'audit-shared-store', baseSemanticRevision: reopenedAudit.semanticRevision, readEvidenceIds: findings[0].evidenceIds, queryIds: [], commands: [
			{ kind: 'element', ref: storeId, element: { kind: 'resource', name }, evidenceIds: findings[0].evidenceIds },
		] }],
	});
	assert.equal((await storeRepair('Inventory')).diagnostics[0].code, 'diagramAuditCorrectionRequired');
	const firstRepair = await storeRepair('Shared Inventory');
	assert.deepEqual(firstRepair.diagnostics, []);
	const partial = await f.request({ action: 'review' });
	assert.deepEqual([partial.data.phase, partial.data.nextFindingId, partial.data.proposal.status], ['repair', findings[1].id, 'invalid']);
	await assert.rejects(f.request({ action: 'publishAll', reviewId: partial.data.reviewId }), /projectNotReady/);
	assert.equal(await active(f.root), initial);

	const lifecycle = 'Shared Inventory Lifecycle';
	const secondRepair = await (await checkpointTools('repair-lifecycle'))('specsplice_audit_repair', {
		findingId: findings[1].id, resolution: 'Added the shared inventory lifecycle view.', proposals: [{ proposalId: 'audit-shared-lifecycle', baseSemanticRevision: firstRepair.semanticRevision, readEvidenceIds: findings[1].evidenceIds, queryIds: [], commands: [
			{ kind: 'view', ref: '@lifecycle', name: lifecycle, viewKind: 'structure', intent: 'See where items are reserved and released.', elementIds: [storeId, proposal.aliases['@feature'], returnProposal.aliases['@feature']], relationIds: [] },
		] }],
	});
	assert.deepEqual(secondRepair.diagnostics, []);
	const review = await f.request({ action: 'review' });
	assert.deepEqual([review.data.phase, review.data.proposal.status, review.data.images.length], ['review', 'ready', 4]);
	assert.equal(review.data.auditReport.summary, summary);
	assert.deepEqual(review.data.auditReport.findings.map(finding => [finding.id, Boolean(finding.resolution)]), findings.map(finding => [finding.id, true]));
	const auditedSession = await readFile(sessionFile, 'utf8');
	const changedSession = JSON.parse(auditedSession);
	changedSession.proposals.find(proposal => proposal.id === 'stock-first').patch.find(patch => patch.id === stockViewId).value.spec.intent = 'Changed scope of the staged stock view';
	try {
		await writeFile(sessionFile, JSON.stringify(changedSession));
		const staleReview = await f.request({ action: 'review' });
		assert.deepEqual([staleReview.data.phase, staleReview.data.proposal.status, staleReview.data.auditReport], ['audit', 'invalid', undefined]);
		await assert.rejects(f.request({ action: 'publishAll', reviewId: review.data.reviewId }), /projectReviewChanged/);
	} finally {
		await writeFile(sessionFile, auditedSession);
	}
	const published = await f.request({ action: 'publishAll', reviewId: review.data.reviewId });
	const model = JSON.parse(await readFile(join(published.data.snapshot, 'model.ordito.json'), 'utf8'));
	assert.deepEqual(newElements(model).map(element => element.name).sort(), ['Purchase', 'Returns', 'Shared Inventory']);
	assert.ok(newViews(model).every(view => view.nodes.some(node => node.elementId === storeId)));
	assert.deepEqual(newViews(model).map(view => view.name).sort(), [purchase.name, stock.name, returns.name, lifecycle].sort());
});

test('stale earlier evidence pauses a later running feature and repair preserves canonical IDs', async t => {
	const f = await featureFixture(t);
	await f.tool('specsplice_feature_catalog', { features: [f.purchase, f.returns] });
	await f.tool('specsplice_diagram_plan', { items: [], gaps: ['Feature views cover the project'] });
	const purchase = f.plan('purchase-overview', 'Purchase Overview'), returns = f.plan('returns-overview', 'Returns Overview', [purchase.id]);
	await f.tool('specsplice_diagram_plan', { featureId: 'purchase', items: [purchase] });
	await f.tool('specsplice_task_update', f.update(purchase.id, 'running'));
	const original = await f.tool('specsplice_model_propose', f.proposal(purchase.id, 'original', f.commands(purchase, f.purchase), f.purchase.evidenceIds));
	await f.tool('specsplice_view_preview', { proposalId: 'original' });
	await f.tool('specsplice_task_update', f.update(purchase.id, 'ready', 'original'));
	await f.tool('specsplice_diagram_plan', { featureId: 'returns', items: [returns] });
	await f.tool('specsplice_task_update', f.update(returns.id, 'running'));
	await writeFile(join(f.root, 'purchase.mjs'), 'export function purchase(store) { return store.reserve(1); }\n');
	const reopened = await f.request({ action: 'open' });
	assert.deepEqual([reopened.data.phase, reopened.data.tasks.map(task => task.status)], ['discovery', ['blocked', 'blocked']]);
	const updated = { ...f.purchase, evidenceIds: [await f.evidence('purchase.mjs')] };
	await f.tool('specsplice_feature_catalog', { features: [updated, f.returns] });
	assert.equal((await f.call('specsplice_task_update', f.update(returns.id, 'running'))).diagnostics[0].code, 'diagramTaskOutOfOrder:purchase-overview');
	await f.tool('specsplice_task_update', f.update(purchase.id, 'running'));
	const replacement = await f.tool('specsplice_model_propose', f.proposal(purchase.id, 'replacement', f.commands(purchase, updated), updated.evidenceIds, 'original'));
	assert.deepEqual(replacement.aliases, original.aliases);
	await f.tool('specsplice_view_preview', { proposalId: 'replacement' });
	const next = await f.tool('specsplice_task_update', f.update(purchase.id, 'ready', 'replacement'));
	assert.equal(next.nextTaskId, returns.id);
});

test('a later container discovery appends C4 correction work that can query and reuse its canonical identity', async t => {
	const f = await featureFixture(t, { architecture: 'empty' });
	await f.tool('specsplice_feature_catalog', { features: [] });
	const overview = f.plan('overview', 'Purchase Architecture');
	await f.tool('specsplice_diagram_plan', { items: [overview] });
	await f.tool('specsplice_task_update', f.update(overview.id, 'running'));
	const architecture = await f.tool('specsplice_model_propose', f.proposal(overview.id, 'shared-architecture', [
		{ kind: 'element', ref: '@system', element: { kind: 'system', name: 'Purchase System', scope: 'governed' }, evidenceIds: f.purchase.evidenceIds },
		{ kind: 'element', ref: '@api', element: { kind: 'container', name: 'Purchase Runtime', runtimeKind: 'service' }, evidenceIds: f.purchase.evidenceIds },
		{ kind: 'ownership', ref: '@ownsApi', elementId: '@api', ownerId: '@system', role: 'architecture' },
		{ kind: 'view', ref: '@overview', name: overview.name, viewKind: 'structure', intent: overview.intent, elementIds: ['@system', '@api'], relationIds: [] }
	], f.purchase.evidenceIds));
	await f.tool('specsplice_view_preview', { proposalId: 'shared-architecture' });
	await f.tool('specsplice_task_update', f.update(overview.id, 'ready', 'shared-architecture'));
	const initial = (await f.request({ action: 'status' })).data;
	const containers = initial.plan.items.find(item => item.id === initial.nextTaskId);
	const systemId = architecture.aliases['@system'], apiId = architecture.aliases['@api'];
	await f.tool('specsplice_task_update', f.update(containers.id, 'running'));
	const l2 = await f.tool('specsplice_model_propose', f.proposal(containers.id, 'initial-containers', [
		{ kind: 'view', ref: '@containers', name: containers.name, viewKind: 'c4Container', intent: containers.intent, subjectId: systemId, contextIds: [], elementIds: [systemId, apiId], relationIds: [] }
	], f.purchase.evidenceIds));
	await f.tool('specsplice_view_preview', { proposalId: 'initial-containers' });
	await f.tool('specsplice_task_update', f.update(containers.id, 'ready', 'initial-containers'));
	const beforeDetails = (await f.request({ action: 'status' })).data;
	const components = beforeDetails.plan.items.find(item => item.id === beforeDetails.nextTaskId);
	await f.tool('specsplice_task_update', f.update(components.id, 'running'));
	const l3 = await f.tool('specsplice_model_propose', f.proposal(components.id, 'api-components', [
		{ kind: 'element', ref: '@handler', element: { kind: 'component', name: 'Purchase Handler' }, evidenceIds: f.purchase.evidenceIds },
		{ kind: 'element', ref: '@worker', element: { kind: 'container', name: 'Purchase Worker', runtimeKind: 'service' }, evidenceIds: f.purchase.evidenceIds },
		{ kind: 'ownership', ref: '@ownsHandler', elementId: '@handler', ownerId: apiId, role: 'architecture' },
		{ kind: 'ownership', ref: '@ownsWorker', elementId: '@worker', ownerId: systemId, role: 'architecture' },
		{ kind: 'view', ref: '@components', name: components.name, viewKind: 'c4Component', intent: components.intent, subjectId: apiId, contextIds: [], elementIds: [apiId, '@handler'], relationIds: [] }
	], f.purchase.evidenceIds));
	await f.tool('specsplice_view_preview', { proposalId: 'api-components' });
	await f.tool('specsplice_task_update', f.update(components.id, 'ready', 'api-components'));
	const status = (await f.request({ action: 'status' })).data;
	const correction = status.plan.items.find(item => item.id === status.nextTaskId);
	const workerId = l3.aliases['@worker'];
	assert.deepEqual({ preserved: status.tasks.find(task => task.id === containers.id).status, kind: correction.viewKind, subject: correction.requiredC4SubjectId, appended: status.plan.items.findIndex(item => item.id === correction.id) > status.plan.items.findIndex(item => item.id === components.id) }, {
		preserved: 'ready', kind: 'c4Container', subject: systemId, appended: true
	});
	const inspected = await f.request({ action: 'tool', tool: 'specsplice_project_inspect', arguments: {}, turnId: 'correct-containers', checkpoint: { phase: status.phase, nextTaskId: status.nextTaskId, toolCalls: status.usage.toolCalls, readBytes: status.usage.readBytes } });
	assert.deepEqual(inspected.diagnostics, []);
	assert.equal(inspected.data.exploration.task.id, correction.id);
	assert.match(inspected.data.exploration.task.intent, new RegExp(workerId));
	const worker = await f.tool('specsplice_model_query', { collection: 'elements', id: workerId });
	assert.deepEqual(worker.items.map(element => [element.id, element.name]), [[workerId, 'Purchase Worker']]);
	await f.tool('specsplice_task_update', f.update(correction.id, 'running'));
	await f.tool('specsplice_model_propose', f.proposal(correction.id, 'corrected-containers', [
		{ kind: 'view', ref: l2.aliases['@containers'], name: correction.name, viewKind: 'c4Container', intent: correction.intent, subjectId: systemId, contextIds: [], elementIds: [systemId, apiId, workerId], relationIds: [] }
	], f.purchase.evidenceIds));
	await f.tool('specsplice_view_preview', { proposalId: 'corrected-containers' });
	await f.tool('specsplice_task_update', f.update(correction.id, 'ready', 'corrected-containers'));
	const resumed = (await f.request({ action: 'open' })).data;
	assert.deepEqual(resumed.tasks.filter(task => [containers.id, components.id, correction.id].includes(task.id)).map(task => [task.id, task.status]), [containers, components, correction].map(item => [item.id, 'ready']));
	assert.equal(resumed.plan.items.find(item => item.id === resumed.nextTaskId).requiredC4SubjectId, workerId);
});

test('new generation in an applied legacy session re-enables mandatory C4 coverage before publication', async t => {
	const f = await fixture(t);
	await f.details();
	const originalReview = await f.request({ action: 'review' });
	await f.request({ action: 'publishAll', reviewId: originalReview.data.reviewId });
	const published = await active(f.root);
	assert.equal((await f.request({ action: 'publishAll', reviewId: originalReview.data.reviewId })).data.applied, true);
	const added = { id: 'expanded-containers', name: 'Expanded Containers', viewKind: 'c4Container', intent: 'Include the discovered worker runtime', rationale: 'Keep the runtime architecture complete', dependsOn: [] };
	await f.tool('specsplice_diagram_plan', { items: [...f.plan, added] });
	const draft = await f.propose('added-worker', [
		{ kind: 'element', ref: '@worker', element: { kind: 'container', name: 'Discovered Worker', runtimeKind: 'service' }, evidenceIds: f.overviewCommands[0].evidenceIds },
		{ kind: 'ownership', ref: '@ownsWorker', elementId: '@worker', ownerId: 'architecture.system', role: 'architecture' },
		{ kind: 'view', ref: '@expanded', name: added.name, viewKind: 'c4Container', intent: added.intent, subjectId: 'architecture.system', contextIds: [], elementIds: ['architecture.system', 'architecture.container', '@worker'], relationIds: [] }
	]);
	await f.ready(added.id, 'added-worker');
	const status = (await f.request({ action: 'open' })).data;
	const workerId = draft.data.aliases['@worker'];
	const required = status.plan.items.filter(item => item.requiredC4SubjectId === workerId);
	assert.deepEqual(required.map(item => [item.viewKind, status.tasks.find(task => task.id === item.id).status]), [['c4Component', 'queued']]);
	assert.ok(status.batch.blockers.some(blocker => blocker === 'mandatoryC4ComponentDiagramMissing:' + workerId));
	const review = await f.request({ action: 'review' });
	assert.equal(review.data.proposal.status, 'invalid');
	await assert.rejects(f.request({ action: 'publishAll', reviewId: review.data.reviewId }), /projectNotReady/);
	await assert.rejects(f.request({ action: 'publishAll', reviewId: originalReview.data.reviewId }), /projectReviewChanged/);
	assert.equal(await active(f.root), published);
});
