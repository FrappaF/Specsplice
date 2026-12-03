import { type SemanticModel } from './modelTypes.js';
import { getStateDiagram } from './stateDiagram.js';
import { arrangeDiagram } from './diagramLayout.js';
import { type VisualEditContext, type VisualEditOf } from './visualEditTypes.js';
import { getAvailableDiagramRelations, includeElement, excludeFromView, isDiagramContextElement } from './visualEditSupport.js';
import { addScenarioParticipants, removeScenarioParticipant } from './visualEditScenario.js';

/** Views edits share the caller's transaction and validation boundary. */
export function applyViewsVisualEdit(context: VisualEditContext, edit: VisualEditOf<'c4View' | 'diagram' | 'include' | 'includeRelation' | 'exclude' | 'position' | 'positions' | 'layout' | 'deleteDiagram'>): SemanticModel | undefined {
	const { candidate, view } = context;
	switch (edit.kind) {
		case 'c4View': candidate.views = candidate.views.some(view => view.id === edit.view.id) ? candidate.views.map(view => view.id === edit.view.id ? structuredClone(edit.view) : view) : [...candidate.views, structuredClone(edit.view)]; break;
		case 'diagram':
			candidate.views.push({ id: edit.id, name: edit.name, kind: edit.viewKind, featureId: edit.featureId, nodes: [], relationIds: [] });
			if (!edit.featureId) { delete candidate.views.at(-1)!.featureId; }
			break;
		case 'include': {
			const diagram = view(edit.viewId);
			const element = candidate.semantics.elements.find(element => element.id === edit.id);
			if (diagram.kind === 'state' && element?.kind === 'state' && !getStateDiagram(candidate, diagram).groups.some(group => group.resource.id === element.parentId)) { throw new Error(`Resource is outside this state diagram: ${element.parentId}`); }
			if (isDiagramContextElement(candidate, diagram, edit.id)) { diagram.contextIds = [...new Set([...(diagram.contextIds ?? []), edit.id])]; }
			includeElement(diagram, edit.id, candidate);
			addScenarioParticipants(candidate, diagram, [edit.id]);
			break;
		}
		case 'includeRelation': {
			const diagram = view(edit.viewId);
			if (diagram.relationIds.includes(edit.id)) { break; }
			if (!getAvailableDiagramRelations(candidate, diagram).some(relation => relation.id === edit.id)) { throw new Error(`Relationship cannot be included in this diagram: ${edit.id}`); }
			diagram.relationIds.push(edit.id);
			break;
		}
		case 'exclude': {
			const diagram = view(edit.viewId);
			if (edit.target !== 'element' || !removeScenarioParticipant(candidate, diagram, edit.id)) { excludeFromView(candidate, diagram, edit.id, edit.target); }
			break;
		}
		case 'position':
		case 'positions': {
			const diagram = view(edit.viewId);
			const nodes = new Map<string, typeof diagram.nodes[number]>();
			for (const node of diagram.nodes) {
				if (!nodes.has(node.elementId)) { nodes.set(node.elementId, node); }
			}
			const manualIds = candidate.version === 5 ? diagram.spec?.manualIds : undefined;
			const manual = new Set(manualIds);
			const positions = edit.kind === 'position' ? [{ elementId: edit.id, x: edit.x, y: edit.y }] : edit.nodes;
			for (const { elementId, x, y } of positions) {
				const node = nodes.get(elementId);
				if (!node) { throw new Error(`Unknown node: ${elementId}`); }
				if (node.x === x && node.y === y) { continue; }
				node.x = x;
				node.y = y;
				if (manualIds && !manual.has(elementId)) {
					manualIds.push(elementId);
					manual.add(elementId);
				}
			}
			break;
		}
		case 'layout':
			view(edit.viewId).nodes = arrangeDiagram(candidate, view(edit.viewId), edit.density);
			break;
		case 'deleteDiagram':
			candidate.views = candidate.views.filter(view => view.id !== edit.id);
			break;
	}
	return undefined;
}
