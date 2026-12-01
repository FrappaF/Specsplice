import { acceptsNotationElement } from './modelNotation.js';
import { type ModelView, type SemanticElement, type SemanticModelV4 } from './modelTypes.js';

export interface MandatoryC4Gap {
	code: 'mandatoryC4ArchitectureMissing' | 'mandatoryC4ContainerDiagramMissing' | 'mandatoryC4ComponentDiagramMissing' | 'mandatoryC4ElementsMissing' | 'mandatoryC4ComponentsMissing';
	subjectId?: string;
	viewKind: 'c4Container' | 'c4Component';
	missingElementIds: string[];
	viewIds: string[];
}

/** Derive mandatory C4 views from declared ownership without inventing unsupported architecture or internals. */
export function getMandatoryC4Coverage(model: SemanticModelV4): MandatoryC4Gap[] {
	const elements = new Map(model.semantics.elements.map(element => [element.id, element]));
	const owners = new Map(model.foundation.ownership.filter(entry => entry.role === 'architecture').map(entry => [entry.elementId, entry.ownerId]));
	const systems = model.semantics.elements.filter(element => element.kind === 'system' && element.scope === 'governed').sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
	const owningSystem = (element: SemanticElement): SemanticElement | undefined => {
		const visited = new Set([element.id]);
		let ownerId = owners.get(element.id);
		while (ownerId && !visited.has(ownerId)) {
			visited.add(ownerId);
			const owner = elements.get(ownerId);
			if (owner?.kind === 'system') { return owner; }
			ownerId = owners.get(ownerId);
		}
		return undefined;
	};
	// An unknown owner is unfinished architecture; only an explicit external system excludes a container.
	const containers = model.semantics.elements.filter(element => element.kind === 'container' && owningSystem(element)?.scope !== 'external').sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
	const gaps: MandatoryC4Gap[] = [];
	if (!systems.length) { gaps.push({ code: 'mandatoryC4ArchitectureMissing', viewKind: 'c4Container', missingElementIds: [], viewIds: [] }); }
	const inspect = (subject: SemanticElement, viewKind: MandatoryC4Gap['viewKind'], children: SemanticElement[]) => {
		const views = model.views.filter(view => view.kind === viewKind && view.subjectId === subject.id).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
		const viewIds = views.map(view => view.id);
		const required = [subject.id, ...children.map(element => element.id)].sort();
		const gap = (code: MandatoryC4Gap['code'], missingElementIds: string[]): MandatoryC4Gap => ({ code, subjectId: subject.id, viewKind, missingElementIds, viewIds });
		if (!views.length) {
			gaps.push(gap(viewKind === 'c4Container' ? 'mandatoryC4ContainerDiagramMissing' : 'mandatoryC4ComponentDiagramMissing', required));
		} else {
			const missing = (view: ModelView) => required.filter(id => !view.nodes.some(node => node.elementId === id));
			// One coherent view must cover the subject; separate partial views do not satisfy the obligation together.
			const closest = views.map(missing).sort((a, b) => a.length - b.length)[0];
			if (closest.length) { gaps.push(gap('mandatoryC4ElementsMissing', closest)); }
		}
		if (viewKind === 'c4Component' && (!children.length || views.length && !views.some(view => view.nodes.some(node => children.some(element => element.id === node.elementId))))) {
			gaps.push(gap('mandatoryC4ComponentsMissing', children.map(element => element.id).sort()));
		}
	};
	for (const system of systems) {
		if (!containers.some(container => owningSystem(container)?.id === system.id)) { gaps.push({ code: 'mandatoryC4ArchitectureMissing', subjectId: system.id, viewKind: 'c4Container', missingElementIds: [], viewIds: [] }); }
		inspect(system, 'c4Container', model.semantics.elements.filter(element => owners.get(element.id) === system.id && acceptsNotationElement('c4Container', element)));
	}
	for (const container of containers) {
		if (owningSystem(container)?.scope !== 'governed') {
			gaps.push({ code: 'mandatoryC4ArchitectureMissing', subjectId: container.id, viewKind: 'c4Component', missingElementIds: [], viewIds: model.views.filter(view => view.kind === 'c4Component' && view.subjectId === container.id).map(view => view.id).sort() });
		}
		inspect(container, 'c4Component', model.semantics.elements.filter(element => owners.get(element.id) === container.id && element.kind !== 'container' && acceptsNotationElement('c4Component', element)));
	}
	return gaps;
}
