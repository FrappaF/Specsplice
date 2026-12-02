import '../../scripts/source-loader.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SemanticModelV4 } from '../../../src/vs/workbench/contrib/specsplice/common/modelTypes.ts';

const { auditDiagram, auditReuse, auditTouchesViews } = await import('../diagramAudit.ts');
const { emptyFoundation } = await import('../../../src/vs/workbench/contrib/specsplice/common/modelFoundation.ts');

function model(): SemanticModelV4 {
	return {
		version: 5, id: 'shop', name: 'Shop', foundation: emptyFoundation(), codeMappings: [], verifications: [],
		semantics: { elements: [{ id: 'checkout', name: 'Checkout', kind: 'feature' }, { id: 'cart', name: 'Cart', kind: 'resource' }], relations: [] },
		views: [{ id: 'buy', name: 'Buy', kind: 'sequence', featureId: 'checkout', interactionId: 'scenario', nodes: [{ elementId: 'cart', x: 0, y: 0 }], relationIds: [] }],
	};
}

test('diagram audit returns source anchors cited only by ordering and membership assertions', () => {
	const draft = model();
	draft.foundation.occurrences = ['reserve', 'buy'].map(id => ({ id: 'step-' + id, from: 'cart', to: 'cart', name: id, profile: 'descriptive' }));
	draft.foundation.interactions.push({ id: 'scenario', profile: 'descriptive', occurrenceIds: ['step-reserve', 'step-buy'], frameIds: [],
		description: { trigger: 'Confirm', scope: 'Checkout', participantIds: ['cart'], evidenceIds: [], order: [{ before: 'step-reserve', after: 'step-buy', basis: 'observed', evidenceIds: ['order-source'] }] } });
	draft.foundation.memberships.push({ id: 'member', elementId: 'cart', featureId: 'checkout' });
	draft.foundation.assertions.push({ id: 'belongs', subject: { kind: 'membership', id: 'member' }, field: '/featureId', value: { state: 'known', value: 'checkout' },
		provenance: { kind: 'extracted', producer: 'test', revision: 'v1' }, acceptance: { status: 'proposed', revision: 'v1' }, evidenceIds: ['membership-source'] });
	draft.foundation.evidence = ['order-source', 'membership-source', 'unrelated'].map(id => ({ id, revision: 'v1', file: 'checkout.ts', start: 0, end: 1, encoding: 'utf-16', producer: 'test', producerVersion: '1', nature: 'text', factIds: [] }));

	const { objects } = auditDiagram(draft, { viewId: 'buy' });
	const ids = (collection: string) => objects.items.flatMap(entry => entry.collection === collection && 'id' in entry.value ? [entry.value.id] : []);
	assert.deepEqual([ids('elements'), ids('assertions'), ids('evidence')], [['checkout', 'cart'], ['belongs'], ['order-source', 'membership-source']]);
});

test('reuse audit tracks feature scopes and preserves the first twenty peers across pages', () => {
	const draft = model();
	draft.views.push({ id: 'inventory', name: 'Inventory', kind: 'structure', featureId: 'checkout', nodes: [{ elementId: 'cart', x: 0, y: 0 }], relationIds: [] });
	const peers = Array.from({ length: 60 }, (_, i) => ({ id: 'resource-' + i, name: 'Storage', kind: 'resource' as const }));
	draft.semantics.elements.push(...peers);
	const first = auditReuse(draft, { limit: 25 });
	const next = auditReuse(draft, { cursor: first.objects.nextCursor!, limit: 1 });
	const ids = peers.map(peer => peer.id);
	assert.deepEqual([first.sharedElements, first.objects.items[0].viewIds, first.objects.items[2].sameNameIds, next.objects.items[0].sameNameIds],
		[2, ['buy', 'inventory'], ids.slice(1, 21), ids.slice(0, 20)]);
});

test('repair relevance compares the final semantic changes projected by the affected views', () => {
	const draft = model();
	const unrelated = structuredClone(draft);
	unrelated.views[0].spec = { intent: '', revision: 'repair', layoutRevision: 'repair', projectionRevision: 'repair', manualIds: ['cart'] };
	unrelated.views[0].nodes[0].x += 200;
	unrelated.semantics.elements.push({ id: 'outside', name: 'Outside', kind: 'component' });
	const member = structuredClone(unrelated);
	member.foundation.memberships.push({ id: 'member', elementId: 'cart', featureId: 'checkout' });
	const renamed = structuredClone(unrelated);
	renamed.semantics.elements[0].name = 'Express checkout';

	const affected = ['buy'];
	assert.deepEqual([auditTouchesViews(draft, unrelated, affected), auditTouchesViews(unrelated, member, affected),
		auditTouchesViews(member, unrelated, affected), auditTouchesViews(draft, renamed, affected)], [false, true, true, true]);
});
