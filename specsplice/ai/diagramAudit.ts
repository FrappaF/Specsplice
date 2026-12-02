import { explorationPage, sourceRole } from '../code-import/explorationIndex.ts';
import type { CodeImport } from '../code-import/importCode.ts';
import { contentHash } from '../runtime/sourceChanges.ts';
import { canonicalJson, semanticContent } from '../../src/vs/workbench/contrib/specsplice/common/modelSerialization.ts';
import type { ModelInteraction, ModelView, SemanticModelV4 } from '../../src/vs/workbench/contrib/specsplice/common/modelTypes.ts';

interface PageRequest { cursor?: string; limit?: number }

function viewElementIds(view: ModelView, interaction?: ModelInteraction): Set<string> {
	const ids = new Set([...view.nodes.map(node => node.elementId), ...view.contextIds ?? [], ...interaction?.description?.participantIds ?? []]);
	if (view.subjectId) { ids.add(view.subjectId); }
	if (view.featureId) { ids.add(view.featureId); }
	return ids;
}

function viewContent(views: ModelView[]) {
	return views.map(({ spec, nodes, ...view }) => ({ ...view, elementIds: nodes.map(node => node.elementId), intent: spec?.intent ?? '' }));
}

/** Semantic objects projected by the selected views, including their feature and C4 scope. */
function viewObjects(model: SemanticModelV4, views: ModelView[]) {
	const interactionIds = new Set(views.map(view => view.interactionId));
	const interactions = model.foundation.interactions.filter(entry => interactionIds.has(entry.id));
	const participants = new Set(views.flatMap(view => [...viewElementIds(view)]));
	for (const interaction of interactions) {
		for (const id of interaction.description?.participantIds ?? []) { participants.add(id); }
	}
	const relationIds = new Set(views.flatMap(view => view.relationIds));
	const occurrenceIds = new Set(interactions.flatMap(entry => entry.occurrenceIds)), frameIds = new Set(interactions.flatMap(entry => entry.frameIds));
	return {
		elements: model.semantics.elements.filter(entry => participants.has(entry.id)),
		relations: model.semantics.relations.filter(entry => relationIds.has(entry.id)),
		interactions, occurrences: model.foundation.occurrences.filter(entry => occurrenceIds.has(entry.id)),
		frames: model.foundation.frames.filter(entry => frameIds.has(entry.id)),
		ownership: model.foundation.ownership.filter(entry => participants.has(entry.elementId) || participants.has(entry.ownerId)),
		memberships: model.foundation.memberships.filter(entry => participants.has(entry.elementId) || participants.has(entry.featureId)),
	};
}

/** Audit the diagram selections and intent as well as the semantic objects they reference. */
export function auditDraftRevision(model: SemanticModelV4): string {
	return contentHash(canonicalJson({ model: semanticContent(model), views: viewContent(model.views) }));
}

/** A correction must change the modeled content, not just its provenance or layout revisions. */
export function auditCorrectionContent(model: SemanticModelV4): string {
	const { ownership, memberships, interactions, occurrences, frames } = model.foundation;
	return canonicalJson({ semantics: model.semantics, views: viewContent(model.views), ownership, memberships, interactions, occurrences, frames });
}

/** Repairs can change a view directly or change objects projected into that view. */
export function auditTouchesViews(before: SemanticModelV4, after: SemanticModelV4, viewIds: string[]): boolean {
	const affected = new Set(viewIds);
	const content = (model: SemanticModelV4) => {
		const views = model.views.filter(view => affected.has(view.id));
		return canonicalJson({ views: viewContent(views), ...viewObjects(model, views) });
	};
	return content(before) !== content(after);
}

/** Give the reviewer a single inventory for comparing the generated set with imported source. */
export function auditInventory(state: CodeImport, model: SemanticModelV4, input: PageRequest) {
	const files = state.files.map(file => ({ file: file.file, revision: file.status === 'excluded' ? undefined : file.revision, status: file.status, role: sourceRole(file.file) }));
	return {
		files: explorationPage(files, state.revision, { audit: 'files' }, input.cursor, input.limit ?? 25),
		views: model.views.map(({ id, name, kind, featureId, interactionId }) => ({ id, name: name.slice(0, 250), kind, featureId, interactionId })),
	};
}

/** Include behavior and evidence alongside the view's canonical references. */
export function auditDiagram(model: SemanticModelV4, input: PageRequest & { viewId: string }) {
	const view = model.views.find(view => view.id === input.viewId);
	if (!view) { throw new Error('unknownAuditView:' + input.viewId); }
	const { elements, relations, occurrences, frames, ownership, memberships, interactions: [interaction] } = viewObjects(model, [view]);
	const objects = [...elements, ...relations, ...occurrences, ...frames, ...ownership, ...memberships];
	const subjectIds = new Set([view.id, interaction?.id, ...objects.map(entry => entry.id)]);
	const assertions = model.foundation.assertions.filter(entry => subjectIds.has(entry.subject.id));
	const description = interaction?.description;
	const order = description?.order ?? [];
	const evidenceIds = new Set([...(description?.evidenceIds ?? []), ...order.flatMap(edge => edge.evidenceIds), ...occurrences.flatMap(entry => entry.evidenceIds ?? []), ...assertions.flatMap(entry => entry.evidenceIds ?? [])]);
	for (const frame of frames) {
		if (frame.kind === 'unspecified') { for (const operand of frame.description?.operands ?? []) { for (const id of operand.evidenceIds) { evidenceIds.add(id); } } }
	}
	const entries = [
		...elements.map(value => ({ collection: 'elements', value })), ...relations.map(value => ({ collection: 'relations', value })),
		...ownership.map(value => ({ collection: 'ownership', value })), ...memberships.map(value => ({ collection: 'memberships', value })),
		...occurrences.map(value => ({ collection: 'occurrences', value })), ...frames.map(value => ({ collection: 'frames', value })),
		...order.map(value => ({ collection: 'order', value })),
		...assertions.map(value => ({ collection: 'assertions', value })),
		...(model.foundation.evidence ?? []).filter(entry => evidenceIds.has(entry.id)).map(value => ({ collection: 'evidence', value })),
	];
	return { view, interaction: interaction && { id: interaction.id, profile: interaction.profile, authored: interaction.authored, trigger: description?.trigger, scope: description?.scope, participantIds: description?.participantIds, occurrenceIds: interaction.occurrenceIds, frameIds: interaction.frameIds }, objects: explorationPage(entries, contentHash(canonicalJson(entries)), { audit: 'diagram', viewId: view.id }, input.cursor, input.limit ?? 20) };
}

/** Show actual UUID reuse and possible duplicates, leaving equivalence to source review. */
export function auditReuse(model: SemanticModelV4, input: PageRequest) {
	const usage = new Map<string, Set<string>>();
	const interactions = new Map(model.foundation.interactions.map(entry => [entry.id, entry]));
	for (const view of model.views) {
		const interaction = view.interactionId ? interactions.get(view.interactionId) : undefined;
		for (const id of [...viewElementIds(view, interaction), ...view.relationIds]) {
			let views = usage.get(id);
			if (!views) { usage.set(id, views = new Set()); }
			views.add(view.id);
		}
	}
	const evidence = Map.groupBy(model.foundation.assertions, entry => entry.subject.id);
	const describe = (entry: { id: string; name: string; kind: string }, collection: 'element' | 'relation') => ({
		id: entry.id, name: entry.name, kind: entry.kind, collection, viewIds: [...usage.get(entry.id) ?? []],
		evidenceIds: [...new Set(evidence.get(entry.id)?.flatMap(assertion => assertion.evidenceIds ?? []))].slice(0, 20),
	});
	const entries = [
		...model.semantics.elements.map(entry => ({ ...describe(entry, 'element') })),
		...model.semantics.relations.map(entry => ({ ...describe({ ...entry, name: entry.name ?? '' }, 'relation'), from: entry.from, to: entry.to })),
	];
	const nameKey = (entry: typeof entries[number]) => `${entry.collection}:${entry.kind}:${entry.name.trim().toLowerCase()}`;
	const names = Map.groupBy(entries, nameKey);
	const objects = entries.map(entry => {
		// At most one of the first 21 candidates is the object itself.
		const peers = names.get(nameKey(entry))!.slice(0, 21);
		return { ...entry, sameNameIds: peers.filter(other => other.id !== entry.id).slice(0, 20).map(other => other.id) };
	});
	return { sharedElements: objects.filter(entry => entry.collection === 'element' && entry.viewIds.length > 1).length, sharedRelations: objects.filter(entry => entry.collection === 'relation' && entry.viewIds.length > 1).length, objects: explorationPage(objects, contentHash(canonicalJson(objects)), { audit: 'reuse' }, input.cursor, input.limit ?? 25) };
}
