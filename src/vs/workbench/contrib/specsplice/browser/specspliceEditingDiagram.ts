import { localize } from '../../../../nls.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { SemanticElement } from '../common/modelTypes.js';
import { acceptsNotationElement } from '../common/modelNotation.js';
import { getAvailableDiagramRelations, isDiagramContextElement } from '../common/visualEditSupport.js';
import { elementLabels, relationLabels } from './specspliceLabels.js';
import { isSequenceMessage } from '../common/sequenceDiagram.js';
import { getStateDiagram, isResourceTransition } from '../common/stateDiagram.js';
import { getEditableScenario, getElementPath } from '../common/visualNavigation.js';
import { type SpecspliceEditingContext } from './specspliceEditingContext.js';
import { type SpecspliceEditingCommand } from './specspliceEditingCommands.js';
import { SpecspliceFormDialog } from './specspliceFormDialog.js';
import { createSpecspliceDiagramForm, createSpecspliceElementForm } from './specspliceCreationForms.js';
import { editSpecspliceRelationForm } from './specspliceRelationForm.js';
import { editSpecspliceDescriptiveMessage } from './specspliceDescriptiveInteractionEditing.js';

/** Collects diagram intent; domain mutation remains in the project service. */
export async function runSpecspliceDiagramCommand(ui: SpecspliceEditingContext, command: Extract<SpecspliceEditingCommand, 'addDiagram' | 'addElement' | 'addExisting' | 'addExistingRelation' | 'addExistingState' | 'includeLifecycle' | 'addTransition' | 'addSequenceMessage' | 'connect' | 'editRelation' | 'removeElementFromDiagram' | 'removeRelationFromDiagram' | 'renameDiagram' | 'deleteDiagram' | 'renameRelation' | 'condition' | 'relationError' | 'deleteRelation' | 'layout'>, id?: string): Promise<void> {
	const view = ui.project.activeView;
	const model = ui.project.model;
	const context = (element: SemanticElement): string => [model.name, ...getElementPath(model, element.id).slice(0, -1).map(parent => parent.name)].join(' / ');
	const selected = model.semantics.elements.find(element => element.id === ui.project.selectedId);
	const scenario = view && getEditableScenario(model, view);
	if (command === 'addDiagram') {
		const edits = await createSpecspliceDiagramForm(ui.container, model, id);
		if (!edits?.length) { return; }
		ui.edit(edits);
		const diagram = edits.find(edit => edit.kind === 'diagram' || edit.kind === 'stateDiagram');
		if (diagram && (diagram.kind === 'diagram' || diagram.kind === 'stateDiagram')) { ui.project.showDiagram(diagram.id); }
	}
	if (command === 'addElement' && view) {
		const value = await createSpecspliceElementForm(ui.container, model, view);
		if (!value) { return; }
		const elementId = generateUuid();
		ui.edit({ kind: 'element', id: elementId, viewId: view.id, name: value.name, elementKind: value.kind, parentId: value.parentId });
		ui.project.selectElement(elementId);
	}
	if ((command === 'addExisting' || command === 'addExistingState') && view) {
		const resources = view.kind === 'state' ? new Set(getStateDiagram(model, view).groups.map(group => group.resource.id)) : undefined;
		const candidates = model.semantics.elements.filter(element => !view.nodes.some(node => node.elementId === element.id) && !scenario?.description.participantIds.includes(element.id)
			&& acceptsNotationElement(view.kind, element)
			&& (command !== 'addExistingState' || element.kind === 'state')
			&& (!resources || element.kind !== 'state' || resources.has(element.parentId ?? ''))).map(element => ({ label: element.name, description: isDiagramContextElement(model, view, element.id) ? localize('specsplice.includeContext', "Context · {0}", elementLabels[element.kind]) : elementLabels[element.kind], detail: context(element), element }));
		if (!candidates.length) {
			await ui.dialogs.info(command === 'addExistingState' ? localize('specsplice.state.noExisting', "No Existing States to Add") : localize('specsplice.noExisting', "No Existing Elements to Add"), localize('specsplice.noExistingHelp', "There are no compatible elements available to add to {0}. Use {1} to create one.", view.name, view.kind === 'state' ? localize('specsplice.state.addState', "Add State") : localize('specsplice.addElement', "Add Element")));
			return;
		}
		const picked = await ui.quickInput.pick(candidates, { title: command === 'addExistingState' ? localize('specsplice.state.addExisting', "Add Existing State") : localize('specsplice.include', "Add Existing Element") });
		if (picked) {
			ui.edit({ kind: 'include', id: picked.element.id, viewId: view.id });
			ui.project.selectElement(picked.element.id);
		}
	}
	if (command === 'addExistingRelation' && view) {
		const names = new Map(model.semantics.elements.map(element => [element.id, element.name]));
		const candidates = getAvailableDiagramRelations(model, view).map(relation => ({
			label: localize('specsplice.existingRelation', "{0} → {1}: {2}", names.get(relation.from)!, names.get(relation.to)!, relation.name), description: relationLabels[relation.kind], relation
		}));
		if (!candidates.length) {
			await ui.dialogs.info(localize('specsplice.noExistingRelations', "No Existing Relationships to Add"), localize('specsplice.noExistingRelationsHelp', "Include both endpoints with Add Existing Element first. Only compatible relationships that are not already in this diagram are available. Use Connect to create a new relationship."));
			return;
		}
		const picked = await ui.quickInput.pick(candidates, { title: localize('specsplice.addExistingRelation', "Add Existing Relationship") });
		if (picked) { ui.edit({ kind: 'includeRelation', viewId: view.id, id: picked.relation.id }); }
	}
	if (command === 'includeLifecycle' && view?.kind === 'state') {
		const resources = getStateDiagram(model, view).groups.map(group => group.resource);
		const resource = resources.length === 1 ? resources[0] : (await ui.quickInput.pick(resources.map(resource => ({ label: resource.name, description: context(resource), resource })), { title: localize('specsplice.state.pickResource', "Resource Lifecycle") }))?.resource;
		if (resource) { ui.edit({ kind: 'stateLifecycle', viewId: view.id, resourceId: resource.id }); }
	}
	if (command === 'addTransition' && view?.kind === 'state') {
		const resources = new Set(getStateDiagram(model, view).groups.map(group => group.resource.id));
		const names = new Map(model.semantics.elements.map(element => [element.id, element.name]));
		const picked = await ui.quickInput.pick(model.semantics.relations.filter(relation => isResourceTransition(model, relation) && !view.relationIds.includes(relation.id)
			&& resources.has(model.semantics.elements.find(element => element.id === relation.from)!.parentId!)).map(relation => ({ label: localize('specsplice.state.existingTransition', "{0} → {1}: {2}", names.get(relation.from)!, names.get(relation.to)!, relation.name), relation })), { title: localize('specsplice.state.addTransition', "Add Existing Transition") });
		if (picked) {
			ui.edit({ kind: 'stateTransition', viewId: view.id, id: picked.relation.id });
			ui.project.selectElement(picked.relation.from);
		}
	}
	if (command === 'addSequenceMessage' && view && (view.kind === 'sequence' || scenario)) {
		const names = new Map(model.semantics.elements.map(element => [element.id, element.name]));
		const picked = await ui.quickInput.pick(model.semantics.relations.filter(relation => isSequenceMessage(relation) && (scenario || !view.relationIds.includes(relation.id))).map(relation => ({
			label: localize('specsplice.sequence.existing', "{0} → {1}: {2}", names.get(relation.from)!, names.get(relation.to)!, relation.name), description: relationLabels[relation.kind], relation
		})), { title: view.kind === 'activity' ? localize('specsplice.scenario.addExistingStep', "Add Existing Step") : localize('specsplice.sequence.addMessage', "Add Existing Message") });
		if (picked) {
			ui.edit({ kind: 'sequenceMessage', viewId: view.id, id: picked.relation.id });
			ui.project.selectElement(picked.relation.from);
		}
	}
	if (command === 'connect' && view && scenario) {
		const from = id ?? selected?.id;
		return editSpecspliceDescriptiveMessage(ui, view, { from: from && scenario.description.participantIds.includes(from) ? from : undefined });
	}
	if (command === 'connect' && view && selected) {
		const value = await editSpecspliceRelationForm(ui.container, model, { sourceId: selected.id, view });
		if (value) {
			const relationId = generateUuid();
			const { errorCode, ...fields } = value;
			ui.edit([{ kind: 'relation', id: relationId, viewId: view.id, ...fields }, ...(errorCode ? [{ kind: 'relationError' as const, id: relationId, errorCode }] : [])]);
		}
	}
	if (command === 'renameDiagram' && view) {
		const name = await ui.name(view.name);
		if (name) { ui.edit({ kind: 'rename', target: 'diagram', id: view.id, name }); }
	}
	if (command === 'deleteDiagram' && view) {
		if ((await ui.dialogs.confirm({ message: localize('specsplice.deleteDiagram', "Delete Diagram {0}?", view.name), detail: localize('specsplice.keepElements', "Semantic elements and their relationships remain available in the system."), primaryButton: localize('specsplice.delete', "Delete") })).confirmed) {
			ui.edit({ kind: 'deleteDiagram', id: view.id });
		}
	}
	if (command === 'editRelation' && id) {
		const relation = model.semantics.relations.find(relation => relation.id === id);
		if (!relation) { return; }
		const value = await editSpecspliceRelationForm(ui.container, model, { relation });
		if (value) { ui.edit({ kind: 'updateRelation', id, ...value }); }
	}
	if (command === 'removeElementFromDiagram' && view) {
		const element = id ? model.semantics.elements.find(element => element.id === id) : selected;
		if (!element) { return; }
		if (scenario && model.version === 5) {
			const occurrences = model.foundation.occurrences.filter(call => scenario.occurrenceIds.includes(call.id) && (call.from === element.id || call.to === element.id)).length;
			const views = model.views.filter(candidate => candidate.interactionId === scenario.id).length;
			if ((occurrences || views > 1) && !(await ui.dialogs.confirm({
				message: localize('specsplice.scenario.removeParticipantConfirm', "Remove {0} from the Scenario?", element.name),
				detail: occurrences
					? localize('specsplice.scenario.removeParticipantImpact', "Linked diagrams will also lose the {0} associated steps. The shared element remains in the project.", occurrences)
					: localize('specsplice.scenario.removeParticipantShared', "The participant will be removed from every diagram linked to this scenario. The shared element remains in the project."),
				primaryButton: localize('specsplice.scenario.removeParticipantAction', "Remove Participant")
			})).confirmed) { return; }
		}
		ui.edit({ kind: 'exclude', viewId: view.id, id: element.id, target: 'element' });
	}
	if (command === 'removeRelationFromDiagram' && id && view) {
		ui.edit({ kind: 'exclude', viewId: view.id, id, target: 'relation' });
	}
	if ((command === 'condition' || command === 'renameRelation') && id) {
		const relation = model.semantics.relations.find(relation => relation.id === id);
		if (!relation) { return; }
		const dialog = new SpecspliceFormDialog(ui.container, { title: command === 'condition' ? localize('specsplice.editCondition', "Edit Condition") : localize('specsplice.state.eventInput', "Transition Event (Optional)"), description: relation.name });
		try {
			const field = command === 'condition' ? dialog.text(dialog.body, localize('specsplice.conditionInput', "Condition (Optional)"), relation.condition ?? '', { multiline: true }) : dialog.text(dialog.body, localize('specsplice.state.eventInput', "Transition Event (Optional)"), relation.name);
			const value = await dialog.open(() => field.value);
			if (value !== undefined) { ui.edit(command === 'condition' ? { kind: 'condition', id, condition: value } : { kind: 'renameRelation', id, name: value }); }
		} finally { dialog.dispose(); }
	}
	if (command === 'relationError' && id) {
		const relation = model.semantics.relations.find(relation => relation.id === id);
		if (!relation) { return; }
		const errors = model.semantics.elements.find(element => element.id === relation.from)?.behavior?.errors ?? [];
		const picked = await ui.quickInput.pick([
			{ label: localize('specsplice.noRelationError', "No Error"), errorCode: undefined },
			...errors.map(error => ({ label: error.code, description: error.description, errorCode: error.code }))
		], { title: localize('specsplice.relationError', "Relationship Error") });
		if (picked) { ui.edit({ kind: 'relationError', id, errorCode: picked.errorCode }); }
	}
	if (command === 'deleteRelation' && id) {
		if ((await ui.dialogs.confirm({ message: localize('specsplice.deleteRelation', "Delete This Relationship from the System and All Diagrams?"), primaryButton: localize('specsplice.delete', "Delete") })).confirmed) {
			ui.edit({ kind: 'deleteRelation', id });
		}
	}
	if (command === 'layout' && view) {
		const density = await ui.quickInput.pick([
			{ label: localize('specsplice.layout.spacious', "Spacious"), density: 'spacious' as const },
			{ label: localize('specsplice.layout.balanced', "Balanced"), density: 'balanced' as const },
			{ label: localize('specsplice.layout.compact', "Compact"), density: 'compact' as const }
		], { title: localize('specsplice.layout.density', "Diagram Spacing") });
		if (density) { ui.edit({ kind: 'layout', viewId: view.id, density: density.density }); }
	}
}
