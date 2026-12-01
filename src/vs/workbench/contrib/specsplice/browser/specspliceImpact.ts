import * as dom from '../../../../base/browser/dom.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import { SemanticElement, SemanticModel } from '../common/modelTypes.js';
import { getElementEvidence, getModelImpact } from '../common/modelImpact.js';
import { SpecspliceActionMenu } from './specspliceActionMenu.js';
import { SpecspliceControls } from './specspliceControls.js';
import { diagramIcon, elementIcon } from './specspliceIcons.js';
import { describeRecordedEvidence, evidenceSummary, impactReason } from './specspliceImpactContent.js';
import { relationLabels } from './specspliceLabels.js';

/** Evidence disclosures preserve recorded metadata without presenting it as current implementation status. */
export function renderRecordedEvidence(parent: HTMLElement, model: SemanticModel, id: string, controls: SpecspliceControls, key = id): void {
	const section = dom.append(parent, dom.$('section.specsplice-recorded-evidence'));
	section.setAttribute('aria-label', localize('specsplice.evidence.title', "Recorded Evidence"));
	dom.append(section, dom.$('p')).textContent = evidenceSummary(getElementEvidence(model, id));
	const details = controls.details(section, localize('specsplice.evidence.details', "Inspect Recorded Evidence"), `recorded-evidence:${key}`);
	for (const line of describeRecordedEvidence(model, id)) { dom.append(details, dom.$('p')).textContent = line; }
}

/** Each result links back to the shared semantic identity; review scope itself is never persisted in the model. */
export function renderChangeImpact(parent: HTMLElement, model: SemanticModel, id: string, controls: SpecspliceControls, inspect: (id: string) => void, diagram: (id: string) => void): void {
	const impact = getModelImpact(model, id);
	const menu = new SpecspliceActionMenu(controls);
	const root = dom.append(parent, dom.$('section.specsplice-impact'));
	root.setAttribute('aria-label', localize('specsplice.impact.region', "Model Change Impact"));
	const main = dom.append(root, dom.$('div.specsplice-impact-column.specsplice-action-menu'));
	const context = dom.append(root, dom.$('aside.specsplice-impact-column.specsplice-action-menu', { 'aria-label': localize('specsplice.impact.context', "Review Context") }));
	const group = (column: HTMLElement, title: string): HTMLElement => {
		const section = dom.append(column, dom.$('section.specsplice-impact-group'));
		const heading = dom.append(section, dom.$('h2', { id: generateUuid() }));
		heading.textContent = title;
		section.setAttribute('aria-labelledby', heading.id);
		return section;
	};
	const openElement = (parent: HTMLElement, element: SemanticElement, key: string) =>
		menu.action(parent, element.name, () => inspect(element.id), { id: `impact-${key}:${element.id}`, kind: 'navigation', icon: elementIcon(element.kind) });

	const dependents = group(main, localize('specsplice.impact.potentialDependents', "Potential Dependents: {0}", impact.dependents.length));
	for (const entry of impact.dependents) {
		const row = dom.append(dependents, dom.$('div.specsplice-impact-entry'));
		row.dataset.elementId = entry.element.id;
		menu.action(row, entry.element.name, () => inspect(entry.element.id), {
			id: `impact-dependent:${entry.element.id}`, kind: 'navigation', icon: elementIcon(entry.element.kind),
			description: impactReason(model, entry),
			detail: entry.distance === 1 ? localize('specsplice.impact.direct', "Direct") : localize('specsplice.impact.steps', "{0} Steps Away", entry.distance)
		});
	}
	if (!impact.dependents.length) { dom.append(dependents, dom.$('p.specsplice-impact-note')).textContent = localize('specsplice.impact.emptyDependents', "No declared references point to this scope."); }

	const views = group(context, localize('specsplice.impact.diagrams', "Diagrams to Review: {0}", impact.views.length));
	for (const view of impact.views) {
		menu.action(views, view.name, () => diagram(view.id), { id: `impact-view:${view.id}`, kind: 'navigation', icon: diagramIcon(view.kind) });
	}
	if (!impact.views.length) { dom.append(views, dom.$('p.specsplice-impact-note')).textContent = localize('specsplice.impact.emptyDiagrams', "No diagrams reference this scope."); }
	const scope = group(context, localize('specsplice.impact.scopeAndContents', "Selected Scope and Contents"));
	for (const element of impact.scope) { openElement(scope, element, 'scope'); }
	const owners = group(context, localize('specsplice.impact.ownership', "Ownership Context"));
	for (const element of impact.owners) { openElement(owners, element, 'owner'); }
	if (!impact.owners.length) { dom.append(owners, dom.$('p.specsplice-impact-note')).textContent = localize('specsplice.impact.emptyOwners', "No declared owners outside this scope."); }

	const relations = menu.disclosure(main, localize('specsplice.impact.relationships', "Relationships to Review: {0}", impact.relationships.length), 'impact-relationships', { icon: Codicon.link });
	relations.parentElement!.classList.add('specsplice-impact-disclosure', 'specsplice-impact-relationships');
	if (impact.unclassified.length) { dom.append(relations, dom.$('p.specsplice-impact-note')).textContent = localize('specsplice.impact.uncertain', "Unclassified Relationships Not Propagated: {0}", impact.unclassified.length); }
	if (!impact.relationships.length) { dom.append(relations, dom.$('p.specsplice-impact-note')).textContent = localize('specsplice.impact.emptyRelationships', "No declared relationships reach this scope."); }
	const elements = new Map(model.semantics.elements.map(element => [element.id, element]));
	for (const relation of impact.relationships) {
		const row = dom.append(relations, dom.$('div.specsplice-impact-entry.specsplice-impact-relationship'));
		const from = elements.get(relation.from)!, to = elements.get(relation.to)!;
		dom.append(row, dom.$('h3')).textContent = relation.name
			? localize('specsplice.impact.namedRelationship', "{0} · {1}", relationLabels[relation.kind], relation.name)
			: relationLabels[relation.kind];
		const endpoints = dom.append(row, dom.$('div.specsplice-impact-actions'));
		controls.button(endpoints, localize('specsplice.impact.source', "Source: {0}", from.name), () => inspect(from.id), `impact-source:${relation.id}`);
		controls.button(endpoints, localize('specsplice.impact.target', "Target: {0}", to.name), () => inspect(to.id), `impact-target:${relation.id}`);
		if (relation.classification) { dom.append(row, dom.$('p')).textContent = localize('specsplice.impact.unclassifiedRelation', "Unclassified relationship: excluded from propagation."); }
		if (relation.condition) { dom.append(row, dom.$('p')).textContent = localize('specsplice.impact.condition', "Condition: {0}", relation.condition); }
		if (relation.errorCode) { dom.append(row, dom.$('p')).textContent = localize('specsplice.impact.error', "Error: {0}", relation.errorCode); }
	}
	const evidence = group(main, localize('specsplice.impact.evidence', "Evidence to Review"));
	const records = menu.disclosure(evidence, localize('specsplice.impact.evidenceByElement', "Recorded Evidence by Element"), 'impact-records', { icon: Codicon.checklist });
	dom.append(records, dom.$('p.specsplice-impact-note')).textContent = localize('specsplice.evidence.limits', "Records do not establish the current implementation, freshness or latest result. No tests are run by this view.");
	for (const entry of impact.evidence) {
		const row = dom.append(records, dom.$('div.specsplice-impact-entry'));
		row.dataset.elementId = entry.element.id;
		openElement(row, entry.element, 'evidence');
		renderRecordedEvidence(row, model, entry.element.id, controls, `impact:${entry.element.id}`);
	}
}
