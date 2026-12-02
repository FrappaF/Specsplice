import '../../scripts/source-loader.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { DiagramPlanItem } from '../diagramPlanning.ts';
import type { Diagram, DiagramInterpretation } from '../diagramImport.ts';
const { diagramSessionInstruction, diagramToolDefinitions, diagramViewCatalog } = await import('../../../src/vs/workbench/contrib/specsplice/common/diagramTools.ts');
const { diagramCheckpointInstruction, specializedDiagramCheckpointInstruction } = await import('../diagramCheckpoint.ts');
const { diagramPlanningInstruction, diagramViewInstruction, validateDiagramPlan, validatePlannedDiagram } = await import('../diagramPlanning.ts');

test('generation, checkpoint, audit and repair instructions require populated C4 coverage without inventing evidence', () => {
	for (const instruction of [diagramSessionInstruction, diagramCheckpointInstruction, specializedDiagramCheckpointInstruction('audit')!, specializedDiagramCheckpointInstruction('repair')!, diagramPlanningInstruction, diagramViewInstruction]) {
		assert.match(instruction, /c4Container/);
		assert.match(instruction, /c4Component/);
		assert.match(instruction, /[Ee]mpty boundar/);
		assert.match(instruction, /incomplete/);
		assert.match(instruction, /[Ss]ource|evidence/);
		assert.match(instruction, /invent/);
	}
	assert.match(diagramSessionInstruction, /subjectId/);
	assert.match(diagramCheckpointInstruction, /tool-owned mandatory C4 tasks may appear/);
	assert.match(diagramViewCatalog.find(view => view.kind === 'c4Component')!.requirements.join(' '), /every owned container/);
});

test('mandatory C4 completion reuses the view identity without borrowing a completed task proposal', () => {
	const propose = diagramToolDefinitions.find(tool => tool.name === 'specsplice_model_propose')!.description;
	const preview = diagramToolDefinitions.find(tool => tool.name === 'specsplice_view_preview')!.description;
	const update = diagramToolDefinitions.find(tool => tool.name === 'specsplice_task_update')!.description;
	for (const instruction of [diagramCheckpointInstruction, diagramSessionInstruction, propose]) {
		assert.match(instruction, /fresh proposalId/);
		assert.match(instruction, /canonical view ID as the view command ref/);
		assert.match(instruction, /requiredC4ViewId/);
		assert.match(instruction, /active task/);
		assert.match(instruction, /exactly/);
		assert.match(instruction, /supersede/);
	}
	assert.match(diagramCheckpointInstruction, /requiredAction from specsplice_project_inspect/);
	assert.match(diagramCheckpointInstruction, /If the active task has no proposalId.*specsplice_model_propose/);
	assert.match(diagramCheckpointInstruction, /If plannedProposalNotReady occurs.*create its missing linked proposal/);
	assert.match(preview, /previewing another task’s proposal does not count/);
	assert.match(update, /if it has no linked proposal, create one with specsplice_model_propose before retrying ready/);
});

function fixture() {
	const concept = (key: string, kind: DiagramInterpretation['concepts'][number]['kind'], parent: string | null = null) => ({ key, kind, name: key, description: key, feature: 'shop', parent, source: 'u0' });
	const model: DiagramInterpretation = {
		summary: 'Shop architecture', questions: [], features: [{ key: 'shop', name: 'Shop', description: 'Shop capabilities' }], elements: [], diagrams: [],
		concepts: [concept('shop', 'system'), concept('api', 'container', 'c:shop'), concept('store', 'container', 'c:shop'), concept('orders', 'component', 'c:api'), concept('port', 'interface', 'c:api'), concept('records', 'resource', 'c:store')],
		relations: [{ key: 'uses', kind: 'dependency', from: 'c:orders', to: 'c:port', name: 'Uses storage port', condition: null, classification: 'inferred', evidence: ['u0'] }]
	};
	const item = (key: string, kind: DiagramPlanItem['kind'], focus: string[]): DiagramPlanItem => ({ key, kind, focus, name: key, intent: key, feature: null });
	const plan = [item('overview', 'structure', model.concepts.map(concept => 'c:' + concept.key)), item('containers', 'c4Container', ['c:shop', 'c:api', 'c:store']), item('api-components', 'c4Component', ['c:api', 'c:orders', 'c:port']), item('store-components', 'c4Component', ['c:store', 'c:records'])];
	const view = (item: DiagramPlanItem, nodes = item.focus, relations: string[] = []): Diagram => ({ key: item.key, name: item.name, kind: item.kind, feature: item.feature, intent: item.intent, nodes, relations });
	return { model, plan, view };
}

test('legacy plans require a container overview and a detail for each container, including stores', () => {
	const { model, plan } = fixture();
	assert.doesNotThrow(() => validateDiagramPlan(plan, 'overview', [model]));
	const architectureFree = structuredClone(model); architectureFree.concepts = architectureFree.concepts.filter(concept => !['system', 'container'].includes(concept.kind));
	assert.throws(() => validateDiagramPlan([{ ...plan[0], focus: ['c:orders'] }], 'overview', [architectureFree]), /incomplete.*mandatory C4 coverage/);
	for (const missing of ['containers', 'api-components', 'store-components']) {
		assert.throws(() => validateDiagramPlan(plan.filter(item => item.key !== missing), 'overview', [model]), /needs a c4Container view|needs a c4Component detail/);
	}
	const invalidOwner = structuredClone(model); invalidOwner.concepts.find(concept => concept.key === 'store')!.parent = 'f:shop';
	assert.throws(() => validateDiagramPlan(plan, 'overview', [invalidOwner]), /needs a declared system parent/);
});

test('legacy C4 details retain their subject, all discovered internals and evidenced internal links', () => {
	const { model, plan, view } = fixture();
	assert.doesNotThrow(() => validatePlannedDiagram(view(plan[1]), plan[1], [model]));
	assert.doesNotThrow(() => validatePlannedDiagram(view(plan[2], undefined, ['uses']), plan[2], [model]));
	assert.doesNotThrow(() => validatePlannedDiagram(view(plan[3]), plan[3], [model]), 'a single owned resource needs no invented interaction');
	for (const nodes of [['c:api'], ['c:orders', 'c:port'], ['c:api', 'c:orders']]) {
		assert.throws(() => validatePlannedDiagram(view(plan[2], nodes, ['uses']), plan[2], [model]), /incomplete/);
	}
	assert.throws(() => validatePlannedDiagram(view(plan[2]), plan[2], [model]), /internal relationships/);
	const absentInternals = structuredClone(model); absentInternals.concepts = absentInternals.concepts.filter(concept => concept.parent !== 'c:store');
	const revisedPlan = structuredClone(plan); revisedPlan[0].focus = absentInternals.concepts.map(concept => 'c:' + concept.key); revisedPlan[3].focus = ['c:store'];
	assert.throws(() => validateDiagramPlan(revisedPlan, 'overview', [absentInternals]), /incomplete.*discover its internal elements/);
});

test('legacy overview synthesis cannot silently drop a container discovered in an earlier batch', () => {
	const { model, plan } = fixture();
	const incompleteOverview = structuredClone(model); incompleteOverview.concepts = incompleteOverview.concepts.filter(concept => !['store', 'records'].includes(concept.key));
	const incompletePlan = plan.filter(item => item.key !== 'store-components').map(item => ({ ...item, focus: item.focus.filter(ref => !['c:store', 'c:records'].includes(ref)) }));
	assert.throws(() => validateDiagramPlan(incompletePlan, 'overview', [model, incompleteOverview]), /needs a c4Container view|needs a c4Component detail/);
});
