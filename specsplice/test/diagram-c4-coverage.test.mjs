import { test } from 'node:test';
import assert from 'node:assert/strict';
import '../scripts/source-loader.mjs';

const { getMandatoryC4Coverage } = await import('../../src/vs/workbench/contrib/specsplice/common/diagramC4Coverage.ts');
const { blueprintFixture } = await import('../../src/vs/workbench/contrib/specsplice/test/common/blueprintFixture.ts');

function complete() {
	const model = structuredClone(blueprintFixture);
	model.views.push({ id: 'c4.store', name: 'Store Components', kind: 'c4Component', subjectId: 'container.store', contextIds: [], nodes: [{ elementId: 'container.store', x: 0, y: 0 }, { elementId: 'component.stock', x: 0, y: 0 }], relationIds: [] });
	return model;
}

test('mandatory C4 coverage accepts populated system and per-container views in v4 and v5 without changing the model', () => {
	for (const version of [4, 5]) {
		const model = complete(); model.version = version;
		const before = structuredClone(model);
		assert.deepEqual(getMandatoryC4Coverage(model), []);
		assert.deepEqual(model, before);
	}
});

test('mandatory C4 coverage requires architecture and cannot pass vacuously without governed systems or containers', () => {
	const model = complete();
	model.semantics.elements = model.semantics.elements.filter(element => element.kind !== 'system' || element.scope !== 'governed');
	assert.deepEqual(getMandatoryC4Coverage(model).filter(gap => gap.viewKind === 'c4Container'), [{ code: 'mandatoryC4ArchitectureMissing', viewKind: 'c4Container', missingElementIds: [], viewIds: [] }]);
	assert.deepEqual(getMandatoryC4Coverage(model).filter(gap => gap.code === 'mandatoryC4ArchitectureMissing' && gap.viewKind === 'c4Component').map(gap => gap.subjectId), ['container.api', 'container.store']);
	const noContainers = complete();
	noContainers.semantics.elements = noContainers.semantics.elements.filter(element => element.kind !== 'container');
	assert.ok(getMandatoryC4Coverage(noContainers).some(gap => gap.code === 'mandatoryC4ArchitectureMissing' && gap.subjectId === 'system.shop'));
});

test('mandatory C4 coverage requires exact subject and kind rather than matching names or context nodes', () => {
	const model = complete();
	const view = model.views.find(view => view.id === 'c4.store');
	view.name = model.views.find(view => view.id === 'c4.l3').name;
	view.subjectId = 'container.api';
	model.views.push({ ...structuredClone(view), id: 'wrong-kind', subjectId: 'container.store', kind: 'structure' });
	assert.deepEqual(getMandatoryC4Coverage(model), [{ code: 'mandatoryC4ComponentDiagramMissing', subjectId: 'container.store', viewKind: 'c4Component', missingElementIds: ['component.stock', 'container.store'], viewIds: [] }]);
});

test('mandatory C4 coverage rejects boundary-only views and requires all known owned elements together', () => {
	const model = complete();
	const view = model.views.find(view => view.id === 'c4.l3');
	view.nodes = [{ elementId: 'container.api', x: 0, y: 0 }];
	const gaps = getMandatoryC4Coverage(model);
	assert.deepEqual(gaps.map(gap => [gap.code, gap.subjectId, gap.missingElementIds]), [
		['mandatoryC4ElementsMissing', 'container.api', ['component.audit', 'component.checkout']],
		['mandatoryC4ComponentsMissing', 'container.api', ['component.audit', 'component.checkout']]
	]);
	view.nodes.push({ elementId: 'component.checkout', x: 0, y: 0 });
	model.views.push({ ...structuredClone(view), id: 'other-api-view', nodes: [{ elementId: 'container.api', x: 0, y: 0 }, { elementId: 'component.audit', x: 0, y: 0 }] });
	assert.deepEqual(getMandatoryC4Coverage(model), [{ code: 'mandatoryC4ElementsMissing', subjectId: 'container.api', viewKind: 'c4Component', missingElementIds: ['component.audit'], viewIds: ['c4.l3', 'other-api-view'] }]);
});

test('mandatory C4 coverage retains discovery gaps for stores without inventing internal components', () => {
	const model = complete();
	model.foundation.ownership = model.foundation.ownership.filter(entry => entry.elementId !== 'component.stock');
	assert.deepEqual(getMandatoryC4Coverage(model), [{ code: 'mandatoryC4ComponentsMissing', subjectId: 'container.store', viewKind: 'c4Component', missingElementIds: [], viewIds: ['c4.store'] }]);
	model.views = model.views.filter(view => view.id !== 'c4.store');
	assert.deepEqual(getMandatoryC4Coverage(model).map(gap => gap.code), ['mandatoryC4ComponentDiagramMissing', 'mandatoryC4ComponentsMissing']);
});

test('mandatory C4 coverage follows governed ownership, ignores external containers and lifecycle ownership', () => {
	const model = complete();
	model.semantics.elements.push({ id: 'external-container', kind: 'container', name: 'External Runtime' }, { id: 'nested-container', kind: 'container', name: 'Nested Runtime' }, { id: 'lifecycle-resource', kind: 'resource', name: 'Lifecycle' });
	model.foundation.ownership.push(
		{ id: 'external-owner', elementId: 'external-container', ownerId: 'system.payments', role: 'architecture' },
		{ id: 'nested-owner', elementId: 'nested-container', ownerId: 'container.api', role: 'architecture' },
		{ id: 'lifecycle-owner', elementId: 'lifecycle-resource', ownerId: 'container.api', role: 'lifecycle' }
	);
	assert.deepEqual(getMandatoryC4Coverage(model).map(gap => [gap.code, gap.subjectId]), [['mandatoryC4ComponentDiagramMissing', 'nested-container'], ['mandatoryC4ComponentsMissing', 'nested-container']]);
	model.foundation.ownership.find(entry => entry.id === 'nested-owner').ownerId = 'nested-container';
	assert.deepEqual(getMandatoryC4Coverage(model).map(gap => [gap.code, gap.subjectId]), [['mandatoryC4ArchitectureMissing', 'nested-container'], ['mandatoryC4ComponentDiagramMissing', 'nested-container'], ['mandatoryC4ComponentsMissing', 'nested-container']]);
});

test('mandatory C4 coverage never skips an unowned container or treats lifecycle ownership as architecture', () => {
	const model = complete();
	model.semantics.elements.push({ id: 'orphan', kind: 'container', name: 'Unknown Runtime' });
	const before = structuredClone(model);
	assert.deepEqual(getMandatoryC4Coverage(model), [
		{ code: 'mandatoryC4ArchitectureMissing', subjectId: 'orphan', viewKind: 'c4Component', missingElementIds: [], viewIds: [] },
		{ code: 'mandatoryC4ComponentDiagramMissing', subjectId: 'orphan', viewKind: 'c4Component', missingElementIds: ['orphan'], viewIds: [] },
		{ code: 'mandatoryC4ComponentsMissing', subjectId: 'orphan', viewKind: 'c4Component', missingElementIds: [], viewIds: [] }
	]);
	assert.deepEqual(model, before);
	model.foundation.ownership.push({ id: 'not-architecture', elementId: 'orphan', ownerId: 'system.shop', role: 'lifecycle' });
	assert.ok(getMandatoryC4Coverage(model).some(gap => gap.code === 'mandatoryC4ArchitectureMissing' && gap.subjectId === 'orphan'));
	model.foundation.ownership.at(-1).role = 'architecture';
	assert.ok(!getMandatoryC4Coverage(model).some(gap => gap.code === 'mandatoryC4ArchitectureMissing' && gap.subjectId === 'orphan'));
});

test('mandatory C4 coverage includes directly owned compatible interfaces and resources and detects missing boundaries', () => {
	const model = complete();
	model.semantics.elements.push({ id: 'api-interface', kind: 'interface', name: 'API Interface' }, { id: 'api-resource', kind: 'resource', name: 'API Resource' });
	model.foundation.ownership.push({ id: 'interface-owner', elementId: 'api-interface', ownerId: 'container.api', role: 'architecture' }, { id: 'resource-owner', elementId: 'api-resource', ownerId: 'container.api', role: 'architecture' });
	assert.deepEqual(getMandatoryC4Coverage(model)[0].missingElementIds, ['api-interface', 'api-resource']);
	const view = model.views.find(view => view.id === 'c4.l3');
	view.nodes.push({ elementId: 'api-interface', x: 0, y: 0 }, { elementId: 'api-resource', x: 0, y: 0 });
	view.nodes = view.nodes.filter(node => node.elementId !== 'container.api');
	assert.deepEqual(getMandatoryC4Coverage(model)[0].missingElementIds, ['container.api']);
});

test('mandatory C4 coverage results remain stable when input collections are reordered', () => {
	const model = complete();
	model.views = model.views.filter(view => view.kind !== 'c4Component');
	const gaps = getMandatoryC4Coverage(model);
	model.semantics.elements.reverse(); model.views.reverse(); model.foundation.ownership.reverse();
	assert.deepEqual(getMandatoryC4Coverage(model), gaps);
});
