import '../../scripts/source-loader.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
const { getMandatoryC4Coverage } = await import('../../../src/vs/workbench/contrib/specsplice/common/diagramC4Coverage.ts');
const { blueprintFixture } = await import('../../../src/vs/workbench/contrib/specsplice/test/common/blueprintFixture.ts');
const { canonicalJson } = await import('../../../src/vs/workbench/contrib/specsplice/common/modelSerialization.ts');
const { contentHash } = await import('../../runtime/sourceChanges.ts');
const { diagramFeatureCatalog, diagramFeatureStage, scheduleMandatoryC4Diagrams, stageDiagramProject, validateDiagramPlan } = await import('../diagramProject.ts');

function fixture() {
	const model = structuredClone(blueprintFixture);
	const catalog = diagramFeatureCatalog([{ id: 'checkout', name: 'Checkout', description: 'Place an order', evidenceIds: ['source'], dependsOn: [] }]);
	const plan = validateDiagramPlan([
		{ id: 'overview', name: 'Overview', viewKind: 'structure', intent: 'Orient', rationale: 'Shared', dependsOn: [] },
		{ id: 'feature', name: 'Feature', viewKind: 'structure', intent: 'Feature', rationale: 'Capability', featureId: 'checkout', dependsOn: ['overview'] }
	], catalog);
	const state = {
		plan, tasks: plan.items.map(item => ({ id: item.id, intent: item.intent, status: 'ready', gaps: [] as string[], proposalId: 'proposal-' + item.id, previewedProposalId: 'proposal-' + item.id })),
		featureWorkflow: true as const, featureCatalog: catalog, featurePlans: [{ gaps: [] }, { featureId: 'checkout', gaps: [] }]
	};
	return { model, state };
}

test('mandatory C4 tasks append after all feature drafts and merge gaps for the same subject', () => {
	const { model, state } = fixture();
	const originalPlan = state.plan, originalContent = structuredClone(originalPlan);
	const ordinaryIds = state.plan.items.map(item => item.id);
	assert.equal(scheduleMandatoryC4Diagrams(model, state), true);
	assert.notStrictEqual(state.plan, originalPlan);
	assert.deepEqual(originalPlan, originalContent);
	const mandatory = state.plan.items.filter(item => item.requiredC4);
	assert.deepEqual(state.plan.items.slice(0, ordinaryIds.length).map(item => item.id), ordinaryIds);
	assert.deepEqual(mandatory.map(item => [item.viewKind, item.requiredC4SubjectId, item.featureId]), [['c4Component', 'container.store', undefined]]);
	assert.deepEqual(state.tasks.map(task => task.id), state.plan.items.map(item => item.id));
	assert.equal(state.plan.revision, contentHash(canonicalJson(state.plan.items)));
	assert.match(mandatory[0].intent, /component.stock/);
	assert.match(mandatory[0].intent, /cannot be cancelled/);
	assert.deepEqual(diagramFeatureStage(state.featureCatalog, state.featurePlans, state.plan, state.tasks), { phase: 'diagrams', nextTaskId: mandatory[0].id });
});

test('mandatory C4 scheduling waits for ordinary tasks, all feature plans, and an editable unpublished run', () => {
	for (const reason of ['task', 'plans', 'catalog', 'published', 'no-plan']) {
		const { model, state } = fixture();
		if (reason === 'task') { state.tasks[1].status = 'running'; }
		if (reason === 'plans') { state.featurePlans.pop(); }
		if (reason === 'catalog') { delete (state as Partial<typeof state>).featureCatalog; }
		const input = reason === 'published' ? { ...state, publication: { status: 'applied' } } : reason === 'no-plan' ? { ...state, plan: undefined } : state;
		const before = structuredClone(input);
		assert.equal(scheduleMandatoryC4Diagrams(model, input), false, reason);
		assert.deepEqual(input, before, reason);
	}
});

test('a previously applied session enforces mandatory C4 again when it contains new live drafts', () => {
	const { model, state } = fixture();
	const proposal = { version: 2 as const, id: 'new-draft', fingerprint: 'new-draft', baseSemanticRevision: '', aliases: {}, readSet: [], readEvidenceIds: [], queryIds: [], patch: [], status: 'ready' as const, diagnostics: [] };
	const applied = { ...state, publication: { status: 'applied' }, proposals: [{ ...proposal, status: 'applied' as const }] };
	const before = structuredClone(applied);
	assert.equal(scheduleMandatoryC4Diagrams(model, applied), false);
	assert.deepEqual(applied, before);
	const resumed = { ...state, publication: { status: 'applied' }, proposals: [proposal] };
	assert.equal(scheduleMandatoryC4Diagrams(model, resumed), true);
	assert.equal(resumed.plan.items.at(-1)!.requiredC4SubjectId, 'container.store');
});

test('mandatory C4 tasks retain stable IDs and existing feature-view names without duplicate scheduling', () => {
	const { model, state } = fixture();
	model.views.push({ id: 'store-feature', name: 'Existing Store Detail', kind: 'c4Component', subjectId: 'container.store', featureId: 'feature.checkout', contextIds: [], nodes: [{ elementId: 'container.store', x: 0, y: 0 }], relationIds: [] });
	assert.equal(scheduleMandatoryC4Diagrams(model, state), true);
	const before = structuredClone(state);
	assert.equal(scheduleMandatoryC4Diagrams(model, state), false);
	assert.deepEqual(state, before);
	const item = state.plan.items.at(-1)!;
	assert.equal(item.id, 'required-c4-' + contentHash('c4Component:container.store'));
	assert.equal(item.name, 'Existing Store Detail');
	assert.match(item.intent, /store-feature/);
	assert.deepEqual(state.tasks.filter(task => task.id === item.id).length, 1);
});

test('mandatory C4 tasks append corrections for ready or applied work without replacing earlier proposals', () => {
	const { model, state } = fixture();
	scheduleMandatoryC4Diagrams(model, state);
	const task = state.tasks.at(-1)!;
	task.status = 'ready'; task.proposalId = 'ready-draft'; task.previewedProposalId = 'ready-draft';
	const original = structuredClone(task);
	assert.equal(scheduleMandatoryC4Diagrams(model, state), true);
	const correction = state.tasks.at(-1)!;
	assert.notEqual(correction.id, task.id);
	assert.equal(correction.status, 'queued');
	assert.deepEqual(task, original);
	const pending = structuredClone(state);
	assert.equal(scheduleMandatoryC4Diagrams(model, state), false);
	assert.deepEqual(state, pending);
	correction.status = 'applied'; correction.proposalId = 'applied-draft';
	assert.equal(scheduleMandatoryC4Diagrams(model, state), true);
	assert.equal(correction.status, 'applied');
	assert.notEqual(state.tasks.at(-1)!.id, correction.id);
	assert.equal(state.tasks.at(-1)!.status, 'queued');
});

test('mandatory C4 scheduling requeues unassigned cancellations and preserves running work as gaps change', () => {
	const { model, state } = fixture();
	scheduleMandatoryC4Diagrams(model, state);
	const task = state.tasks.at(-1)!;
	task.status = 'cancelled';
	assert.equal(scheduleMandatoryC4Diagrams(model, state), true);
	assert.equal(task.status, 'queued');
	task.status = 'running'; task.proposalId = 'running-draft';
	model.views.push({ id: 'store-partial', name: 'Store Partial', kind: 'c4Component', subjectId: 'container.store', contextIds: [], nodes: [{ elementId: 'container.store', x: 0, y: 0 }], relationIds: [] });
	const taskCount = state.tasks.length;
	assert.equal(scheduleMandatoryC4Diagrams(model, state), true);
	assert.deepEqual([state.tasks.length, state.tasks.at(-1)!.id, task.status, task.proposalId], [taskCount, task.id, 'running', 'running-draft']);
	const before = structuredClone(state);
	assert.equal(scheduleMandatoryC4Diagrams(model, state), false);
	assert.deepEqual(state, before);
});

test('a cancelled mandatory task with an assigned proposal gets a fresh correction at the tail', () => {
	const { model, state } = fixture();
	scheduleMandatoryC4Diagrams(model, state);
	const cancelled = state.tasks.at(-1)!;
	cancelled.status = 'cancelled'; cancelled.proposalId = 'excluded-draft'; cancelled.gaps = ['legacy exclusion'];
	const before = structuredClone(cancelled);
	assert.equal(scheduleMandatoryC4Diagrams(model, state), true);
	assert.deepEqual(cancelled, before);
	assert.notEqual(state.tasks.at(-1)!.id, cancelled.id);
	assert.equal(state.tasks.at(-1)!.status, 'queued');
	assert.equal(diagramFeatureStage(state.featureCatalog, state.featurePlans, state.plan, state.tasks).nextTaskId, state.tasks.at(-1)!.id);
});

test('mandatory C4 scheduling discovers architecture first and later appends new container obligations', () => {
	const { model, state } = fixture();
	model.semantics.elements = [];
	model.views = [];
	model.foundation.ownership = [];
	scheduleMandatoryC4Diagrams(model, state);
	const discovery = state.plan.items.at(-1)!;
	assert.deepEqual([discovery.viewKind, discovery.requiredC4SubjectId], ['c4Container', undefined]);
	assert.match(discovery.intent, /discover the governed software system/);
	state.tasks.at(-1)!.status = 'ready';
	Object.assign(model, structuredClone(blueprintFixture));
	scheduleMandatoryC4Diagrams(model, state);
	assert.deepEqual(state.plan.items.filter(item => item.requiredC4).map(item => item.requiredC4SubjectId), [undefined, 'container.store']);
});

test('mandatory C4 tasks never preempt a reopened ordinary feature checkpoint', () => {
	const { model, state } = fixture();
	scheduleMandatoryC4Diagrams(model, state);
	state.tasks.find(task => task.id === 'feature')!.status = 'blocked';
	assert.equal(scheduleMandatoryC4Diagrams(model, state), false);
	assert.deepEqual(diagramFeatureStage(state.featureCatalog, state.featurePlans, state.plan, state.tasks), { phase: 'diagrams', nextFeatureId: 'checkout', nextTaskId: 'feature' });
});

test('resolved C4 coverage retires unassigned pending work without inventing ready proposals', () => {
	const { model, state } = fixture();
	scheduleMandatoryC4Diagrams(model, state);
	model.views.push({ id: 'store', name: 'Store', kind: 'c4Component', subjectId: 'container.store', contextIds: [], nodes: [{ elementId: 'container.store', x: 0, y: 0 }, { elementId: 'component.stock', x: 1, y: 1 }], relationIds: [] });
	assert.deepEqual(getMandatoryC4Coverage(model), []);
	const task = state.tasks.at(-1)!;
	assert.equal(scheduleMandatoryC4Diagrams(model, state), true);
	assert.deepEqual([task.status, task.gaps], ['cancelled', ['mandatoryC4CoverageSatisfiedOrSubjectOutOfScope']]);
	assert.deepEqual(diagramFeatureStage(state.featureCatalog, state.featurePlans, state.plan, state.tasks), { phase: 'review' });
	task.status = 'ready'; task.proposalId = 'completed';
	const before = structuredClone(state);
	assert.equal(scheduleMandatoryC4Diagrams(model, state), false);
	assert.deepEqual(state, before);
});

test('mandatory C4 work retires when a subject is removed or explicitly external but preserves active drafts', () => {
	for (const change of ['removed', 'external']) {
		const { model, state } = fixture();
		scheduleMandatoryC4Diagrams(model, state);
		const task = state.tasks.at(-1)!;
		if (change === 'removed') { model.semantics.elements = model.semantics.elements.filter(element => element.id !== 'container.store'); }
		else { model.foundation.ownership.find(entry => entry.elementId === 'container.store')!.ownerId = 'system.payments'; }
		assert.equal(scheduleMandatoryC4Diagrams(model, state), true);
		assert.equal(task.status, 'cancelled');
		assert.deepEqual(diagramFeatureStage(state.featureCatalog, state.featurePlans, state.plan, state.tasks), { phase: 'review' });
	}
	for (const status of ['running', 'blocked']) {
		const { model, state } = fixture();
		scheduleMandatoryC4Diagrams(model, state);
		const task = state.tasks.at(-1)!;
		task.status = status;
		if (status === 'blocked') { task.proposalId = 'existing-draft'; }
		model.semantics.elements = model.semantics.elements.filter(element => element.id !== 'container.store');
		const before = structuredClone(task);
		scheduleMandatoryC4Diagrams(model, state);
		assert.deepEqual(task, before);
	}
});

test('a retired requirement that becomes relevant again appends fresh work after later checkpoints', () => {
	const { model, state } = fixture();
	scheduleMandatoryC4Diagrams(model, state);
	const retired = state.tasks.at(-1)!;
	const ownership = model.foundation.ownership.find(entry => entry.elementId === 'container.store')!;
	ownership.ownerId = 'system.payments';
	scheduleMandatoryC4Diagrams(model, state);
	assert.equal(retired.status, 'cancelled');
	state.plan.items.push({ id: 'later', name: 'Later', viewKind: 'c4Component', intent: 'Later discovery', rationale: 'Known checkpoint', dependsOn: [], requiredC4: true, requiredC4SubjectId: 'other' });
	state.tasks.push({ id: 'later', intent: 'Later discovery', status: 'ready', gaps: [], proposalId: 'later-draft', previewedProposalId: 'later-draft' });
	ownership.ownerId = 'system.shop';
	scheduleMandatoryC4Diagrams(model, state);
	assert.equal(retired.status, 'cancelled');
	assert.notEqual(state.tasks.at(-1)!.id, retired.id);
	assert.equal(state.plan.items.at(-1)!.requiredC4SubjectId, 'container.store');
	assert.equal(state.tasks.at(-1)!.status, 'queued');
});

test('a later L3 discovery appends an L2 correction after the discovering proposal so canonical objects remain visible', () => {
	const { model, state } = fixture();
	const containers = model.views.find(view => view.id === 'c4.l2')!;
	model.views = model.views.filter(view => view.id !== containers.id);
	scheduleMandatoryC4Diagrams(model, state);
	const l2 = state.tasks.find(task => task.id === state.plan.items.find(item => item.viewKind === 'c4Container')!.id)!;
	const l3 = state.tasks.at(-1)!;
	const proposal = (id, patch) => ({ version: 2, id, fingerprint: id, baseSemanticRevision: '', aliases: {}, readSet: [], readEvidenceIds: [], queryIds: [], patch, status: 'ready', diagnostics: [] });
	const earlier = proposal('containers-proposal', [{ collection: 'views', id: containers.id, before: null, value: containers }]);
	const later = proposal('later-components-proposal', [
		{ collection: 'elements', id: 'container.new', before: null, value: { id: 'container.new', name: 'New Runtime', kind: 'container', runtimeKind: 'service' } },
		{ collection: 'ownership', id: 'new-owner', before: null, value: { id: 'new-owner', elementId: 'container.new', ownerId: 'system.shop', role: 'architecture' } },
		{ collection: 'views', id: 'store-complete', before: null, value: { id: 'store-complete', name: 'Store Components', kind: 'c4Component', subjectId: 'container.store', contextIds: [], nodes: [{ elementId: 'container.store', x: 0, y: 0 }, { elementId: 'component.stock', x: 260, y: 0 }], relationIds: [] } }
	]);
	l2.status = 'ready'; l2.proposalId = earlier.id;
	l3.status = 'ready'; l3.proposalId = later.id;
	const staged = stageDiagramProject(model, [earlier, later]);
	assert.deepEqual(staged.blockers, []);
	scheduleMandatoryC4Diagrams(staged.model, state);
	const correction = state.plan.items.find(item => item.viewKind === 'c4Container' && item.id !== l2.id)!;
	assert.ok(state.plan.items.findIndex(item => item.id === correction.id) > state.plan.items.findIndex(item => item.id === l3.id));
	assert.match(correction.intent, /container.new/);
	assert.deepEqual([l2.status, l2.proposalId, l3.status, l3.proposalId], ['ready', earlier.id, 'ready', later.id]);
	const next = diagramFeatureStage(state.featureCatalog, state.featurePlans, state.plan, state.tasks);
	assert.equal(next.nextTaskId, correction.id);
	const index = state.tasks.findIndex(task => task.id === next.nextTaskId);
	const followingId = [earlier, later].find(proposal => state.tasks.slice(index + 1).some(task => task.proposalId === proposal.id))?.id;
	assert.ok(stageDiagramProject(model, [earlier, later], followingId).model.semantics.elements.some(element => element.id === 'container.new'));
	const before = structuredClone(state);
	assert.equal(scheduleMandatoryC4Diagrams(staged.model, state), false);
	assert.deepEqual(state, before);
});

test('legacy project scheduling does not require feature metadata and cancelled optional work does not waive C4', () => {
	const { model, state } = fixture();
	const legacy = { plan: state.plan, tasks: state.tasks };
	legacy.tasks[1].status = 'cancelled';
	assert.equal(scheduleMandatoryC4Diagrams(model, legacy), true);
	assert.equal(legacy.plan.items.at(-1)!.requiredC4SubjectId, 'container.store');
});
