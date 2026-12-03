import { localize } from '../../../../nls.js';
import * as dom from '../../../../base/browser/dom.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { ModelView, SemanticElement, SemanticModel, SemanticRelation } from '../common/modelTypes.js';
import { ISpecspliceCodeService } from './specspliceCodeService.js';
import { renderModelTaskPreview } from './specspliceTaskPreview.js';
import { specificationEditors } from './specspliceSpecificationContent.js';
import { readinessDiagnosticMessage, readinessEditor } from './specspliceDiagnostics.js';
import { SpecspliceProjectService } from './specspliceProjectService.js';
import { renderBlueprintDetails, renderBlueprintOperation } from './specspliceBlueprintDetails.js';
import { getEditableScenario, getElementViews, getNavigationElements, getProjectedInteraction } from '../common/visualNavigation.js';
import { getScenarioStepSiblings } from '../common/visualEditScenario.js';
import { specspliceInteractionRows } from './specspliceInteractionContent.js';
import { SpecspliceControls } from './specspliceControls.js';
import { SpecspliceActionMenu } from './specspliceActionMenu.js';
import { diagramIcon, elementIcon } from './specspliceIcons.js';
import { elementLabels, relationLabels } from './specspliceLabels.js';
import { getSequenceDiagram } from '../common/sequenceDiagram.js';
import { renderRecordedEvidence } from './specspliceImpact.js';

interface SpecspliceInspectorHost {
	paragraph(parent: HTMLElement, content: string): void;
	button(parent: HTMLElement, label: string, action: () => void, id?: string): HTMLButtonElement;
	readonly root: HTMLElement;
	revealElement(id: string, viewId?: string): void;
	beginConnection?(id: string): Promise<void>;
	relationMenu(id: string, x: number, y: number): void;
}

/** Presents contextual facts, editing and navigation as a structured information sheet. */
export class SpecspliceInspector {
	private readonly menu: SpecspliceActionMenu;

	renderProperties(detail: HTMLElement, model: SemanticModel, view?: ModelView, close?: () => void): void {
		detail.setAttribute('aria-label', localize('specsplice.properties', "Properties"));
		detail.classList.add('specsplice-inspector-sheet');
		const interaction = view && getProjectedInteraction(model, view);
		const scenario = view && getEditableScenario(model, view);
		if (interaction && (model.version === 4 || model.version === 5)) {
			const row = specspliceInteractionRows(model, interaction.id).find(row => row.id === this.project.selectedId);
			if (row) {
				const call = model.foundation.occurrences.find(call => call.id === row.id);
				const frame = model.foundation.frames.find(frame => frame.id === row.id);
				const referenced = frame?.kind === 'ref' ? model.foundation.interactions.find(entry => entry.id === frame.interactionId) : undefined;
				const operation = model.foundation.blueprint?.operations.find(operation => operation.id === (call?.operationId ?? referenced?.execution?.operationId));
				const contract = model.foundation.blueprint?.operations.find(operation => operation.id === interaction.execution?.operationId);
				this.menu.header(detail, call ? call.name ?? operation?.name ?? row.label : row.label, contract?.name ?? localize('specsplice.inspector.interaction', "Interaction"), Codicon.symbolMethod);
				detail.classList.add('specsplice-inspector-tabbed');
				const tabHost = dom.append(detail, dom.$('div.specsplice-inspector-tabs'));
				const tabs = this.controls.tabs(tabHost, 'interaction-inspector', [
					{ id: 'properties', label: localize('specsplice.properties', "Properties") },
					{ id: 'behavior', label: localize('specsplice.inspector.behavior', "Behavior") },
					{ id: 'architecture', label: localize('specsplice.properties.architecture', "Architecture") }
				]);
				const properties = tabs.panels.get('properties')!, behavior = tabs.panels.get('behavior')!, architecture = tabs.panels.get('architecture')!;
				for (const panel of tabs.panels.values()) { panel.classList.add('specsplice-inspector-tab-content'); }
				if (this.project.editable && interaction.execution) { this.menu.action(behavior, localize('specsplice.interaction.edit', "Edit Executable Interaction"), () => this.commandService.executeCommand('specsplice.interaction', interaction.id), { icon: Codicon.edit, emphasis: 'primary' }); }
				if (this.project.editable && scenario && view && (call || frame || row.kind === 'operand')) {
					const label = call
						? view.kind === 'activity' ? localize('specsplice.scenario.editStep', "Edit Step") : localize('specsplice.scenario.editMessage', "Edit Message")
						: row.kind === 'operand' ? localize('specsplice.scenario.editBranch', "Edit Branch") : localize('specsplice.scenario.editFrame', "Edit Frame");
					this.menu.action(properties, label, () => this.commandService.executeCommand('specsplice.editScenario', row.id), { id: `edit-scenario-step:${row.id}`, icon: Codicon.edit, emphasis: 'primary' });
					if (call) {
						const siblings = getScenarioStepSiblings(model, view, call.id);
						const index = siblings.indexOf(call.id);
						this.menu.action(behavior, localize('specsplice.scenario.moveEarlier', "Move Earlier"), () => this.project.edit({ kind: 'sequenceOrder', viewId: view.id, id: call.id, target: 'message', direction: -1 }), { icon: Codicon.arrowUp }).disabled = index <= 0;
						this.menu.action(behavior, localize('specsplice.scenario.moveLater', "Move Later"), () => this.project.edit({ kind: 'sequenceOrder', viewId: view.id, id: call.id, target: 'message', direction: 1 }), { icon: Codicon.arrowDown }).disabled = index < 0 || index >= siblings.length - 1;
						this.menu.action(behavior, localize('specsplice.scenario.removeStep', "Remove Step from Scenario"), () => { this.project.edit({ kind: 'sequenceRemove', viewId: view.id, id: call.id, target: 'message' }); close?.(); }, { icon: Codicon.remove });
					}
				}
				this.menu.info(properties, localize('specsplice.inspector.interaction', "Interaction"), contract?.name ?? interaction.id);
				if (call) {
					this.menu.info(properties, localize('specsplice.inspector.source', "Source"), model.semantics.elements.find(element => element.id === call.from)?.name ?? call.from);
					this.menu.info(properties, localize('specsplice.inspector.target', "Target"), model.semantics.elements.find(element => element.id === call.to)?.name ?? call.to);
					if (call.name || operation) { this.menu.info(properties, localize('specsplice.name', "Name"), call.name ?? operation!.name); }
				} else if (frame) {
					this.menu.info(properties, localize('specsplice.inspector.messages', "Messages"), String(frame.occurrenceIds.length));
					if (frame.kind === 'ref') { this.menu.info(properties, localize('specsplice.inspector.revision', "Referenced Revision"), frame.revision); }
				} else { this.host.paragraph(properties, row.text); }
				this.host.paragraph(behavior, row.text);
				if (operation) { renderBlueprintOperation(behavior, model, operation, this.controls, id => this.project.inspectElement(id)); }
				if (operation) { this.menu.info(architecture, localize('specsplice.inspector.operation', "Operation"), operation.name, Codicon.symbolMethod); }
				const owners = [...new Set([interaction.ownerId, operation?.ownerId].filter((id): id is string => !!id))];
				for (const id of owners) {
					const owner = model.semantics.elements.find(element => element.id === id);
					this.menu.action(architecture, owner?.name ?? id, () => this.project.inspectElement(id), { id: `interaction-owner:${id}`, kind: 'navigation', icon: owner ? elementIcon(owner.kind) : Codicon.organization, description: localize('specsplice.inspector.operationOwner', "Interaction or Operation Owner") });
				}
				if (!owners.length && !operation) { dom.append(architecture, dom.$('p.specsplice-inspector-empty')).textContent = localize('specsplice.inspector.noInteractionArchitecture', "No operation or architectural owner declared for this step."); }
				const participants = [...new Set(call ? [call.from, call.to] : interaction.ownerId ? [interaction.ownerId] : [])];
				if (participants.length) {
					const footer = dom.append(detail, dom.$('footer.specsplice-inspector-footer'));
					const explore = this.menu.section(footer, localize('specsplice.inspector.explore', "Explore"), { compact: true });
					for (const id of participants) {
						const participant = model.semantics.elements.find(element => element.id === id);
						this.menu.action(explore, participant?.name ?? id, () => this.project.selectElement(id), { id: `participant:${id}`, kind: 'navigation', icon: participant ? elementIcon(participant.kind) : Codicon.symbolClass });
					}
				}
				return;
			}
		}
		const element = model.semantics.elements.find(element => element.id === this.project.selectedId);
		if (!element) {
			this.menu.header(detail, localize('specsplice.properties', "Properties"), undefined, Codicon.info);
			this.host.paragraph(detail, localize('specsplice.properties.noSelection', "Select an element or relationship in the diagram to view its properties.")); return;
		}
		const ownerId = element.parentId ?? ((model.version === 4 || model.version === 5) ? model.foundation.ownership.find(owner => owner.elementId === element.id)?.ownerId : undefined);
		const ownerName = model.semantics.elements.find(parent => parent.id === ownerId)?.name;
		const header = this.menu.header(detail, element.name, ownerName ? localize('specsplice.inspector.elementContext', "{0} · {1}", elementLabels[element.kind], ownerName) : elementLabels[element.kind], elementIcon(element.kind));
		if (this.project.editable) {
			this.menu.headerAction(header, localize('specsplice.menu.rename', "Rename"), () => this.commandService.executeCommand('specsplice.renameElement'), Codicon.edit, `rename-element-header:${element.id}`);
		}
		detail.classList.add('specsplice-inspector-tabbed');
		const tabHost = dom.append(detail, dom.$('div.specsplice-inspector-tabs'));
		const tabs = this.controls.tabs(tabHost, 'element-inspector', [
			{ id: 'properties', label: localize('specsplice.properties', "Properties") },
			{ id: 'behavior', label: localize('specsplice.inspector.behavior', "Behavior"), render: panel => this.renderBehavior(panel, model, element) },
			{ id: 'architecture', label: localize('specsplice.properties.architecture', "Architecture"), render: panel => this.renderElementArchitecture(panel, model, element, ownerName ?? ownerId, view, !!interaction, !!scenario) }
		]);
		const properties = tabs.panels.get('properties')!;
		for (const panel of tabs.panels.values()) { panel.classList.add('specsplice-inspector-tab-content'); }
		const canRemoveFromView = !!view && (!interaction || !!scenario) && view.subjectId !== element.id
			&& (scenario ? scenario.description.participantIds.includes(element.id) : view.nodes.some(node => node.elementId === element.id));
		const removeFromDiagram = localize('specsplice.inspector.removeFromDiagram', "Remove from This Diagram");
		const excludeFromView = (viewId: string) => {
			this.project.edit({ kind: 'exclude', viewId, id: element.id, target: 'element' });
			close?.();
		};
		if (element.description) { dom.append(properties, dom.$('p.specsplice-inspector-description')).textContent = element.description; }
		if (this.project.editable) {
			this.menu.action(properties, localize('specsplice.notation.edit', "Edit Attributes and Technology"), () => this.commandService.executeCommand('specsplice.notation', element.id), { icon: Codicon.symbolField, emphasis: 'primary' });
			if (canRemoveFromView && !scenario && view.kind !== 'state' && view.kind !== 'sequence') {
				this.menu.action(properties, removeFromDiagram, () => excludeFromView(view.id), { id: `remove-visible-element:${element.id}`, icon: Codicon.remove });
			}
		}
		if (element.details?.technology) { this.menu.info(properties, localize('specsplice.notation.technology', "Technology"), element.details.technology, Codicon.code); }
		if (element.details?.environment) { this.menu.info(properties, localize('specsplice.notation.environment', "Environment"), element.details.environment, Codicon.symbolProperty); }
		this.renderMembers(properties, element, model);
		const footer = dom.append(detail, dom.$('footer.specsplice-inspector-footer'));
		const explore = this.menu.section(footer, localize('specsplice.inspector.explore', "Explore"), { compact: true });
		if (this.code.context) { this.menu.action(explore, localize('specsplice.openSource', "Open Source"), () => this.code.inspect(element.id), { id: `source:${element.id}`, kind: 'navigation', icon: Codicon.goToFile }).disabled = this.code.busy; }
		if (this.project.section !== 'impact') { this.menu.action(explore, localize('specsplice.showImpact.button', "Show Change Impact"), () => this.project.showImpact(element.id), { id: 'show-impact', kind: 'navigation', icon: Codicon.references }); }
		if (this.project.section === 'diagram') { this.menu.action(explore, localize('specsplice.elementDetails', "Element Details"), () => this.project.inspectElement(element.id), { kind: 'navigation', icon: Codicon.info }); }
		if (element.kind === 'state' && element.parentId) {
			const resource = model.semantics.elements.find(candidate => candidate.id === element.parentId && candidate.kind === 'resource');
			if (resource) { this.menu.action(explore, localize('specsplice.state.resource', "Resource: {0}", resource.name), () => this.project.inspectElement(resource.id), { id: `state-owner:${resource.id}`, kind: 'navigation', icon: elementIcon(resource.kind) }); }
		}
		if (this.project.editable && this.host.beginConnection && view && !interaction && (view.kind !== 'state' || element.kind === 'state')) {
			this.menu.action(footer, localize('specsplice.inspector.createOnCanvas', "Create Relationship on Canvas…"), () => this.host.beginConnection?.(element.id), { id: `canvas-connect:${element.id}`, icon: Codicon.link, description: localize('specsplice.inspector.createOnCanvasHelp', "Choose the target directly in the diagram") });
		}
		const views = getElementViews(model, element.id);
		if (views.length) {
			const perspectives = this.menu.disclosure(footer, localize('specsplice.elementViews', "Diagrams Containing This Element"), `element-views:${element.id}`, { icon: Codicon.graph });
			for (const candidate of views) { this.menu.action(perspectives, candidate.name, () => this.host.revealElement(element.id, candidate.id), { id: `element-view:${candidate.id}`, kind: 'navigation', current: candidate.id === view?.id, icon: diagramIcon(candidate.kind) }); }
		} else if (element.kind !== 'feature') { this.host.paragraph(explore, localize('specsplice.notPlaced', "This element is not placed in a diagram.")); }
		if (this.project.editable) {
			if (view && !interaction && (view.kind !== 'state' || element.kind === 'state')) { this.menu.action(footer, localize('specsplice.connectSelection', "Connect Selection"), () => this.commandService.executeCommand('specsplice.connect'), { icon: Codicon.link, description: localize('specsplice.inspector.connectFormHelp', "Choose the endpoints and details in a form") }); }
			if (canRemoveFromView && scenario) {
				this.menu.action(footer, view.kind === 'activity' ? localize('specsplice.scenario.addStep', "Add Step") : localize('specsplice.scenario.addMessage', "Add Message"), () => this.commandService.executeCommand('specsplice.connect', element.id), { icon: Codicon.link });
			}
			const manage = this.manage(footer, `element-manage:${element.id}`, localize('specsplice.inspector.moreElementActions', "More Element Actions"));
			const edit = this.menu.section(manage, localize('specsplice.inspector.edit', "Edit"), { compact: true });
			this.menu.action(edit, localize('specsplice.renameElement', "Rename Element"), () => this.commandService.executeCommand('specsplice.renameElement'), { icon: Codicon.edit });
			this.menu.action(edit, localize('specsplice.editDescription', "Edit Description"), () => this.commandService.executeCommand('specsplice.description'), { icon: Codicon.info });
			if (view && (canRemoveFromView || !interaction && (view.kind === 'state' || view.kind === 'sequence'))) {
				const diagram = this.menu.section(manage, localize('specsplice.inspector.inDiagram', "In This Diagram"), { compact: true });
				if (view.kind === 'sequence' || scenario) {
					const participants = scenario?.description.participantIds ?? view.nodes.map(node => node.elementId);
					const index = participants.indexOf(element.id);
					this.menu.action(diagram, localize('specsplice.sequence.left', "Move Participant Left"), () => this.project.edit({ kind: 'sequenceOrder', viewId: view.id, id: element.id, target: 'participant', direction: -1 }), { icon: Codicon.arrowLeft }).disabled = index <= 0;
					this.menu.action(diagram, localize('specsplice.sequence.right', "Move Participant Right"), () => this.project.edit({ kind: 'sequenceOrder', viewId: view.id, id: element.id, target: 'participant', direction: 1 }), { icon: Codicon.arrowRight }).disabled = index < 0 || index === participants.length - 1;
					this.menu.action(diagram, scenario ? localize('specsplice.scenario.removeParticipantAction', "Remove Participant") : localize('specsplice.sequence.removeParticipant', "Remove Participant from Diagram"), () => {
						if (scenario) { return this.commandService.executeCommand('specsplice.removeElementFromDiagram', element.id); }
						this.project.edit({ kind: 'sequenceRemove', viewId: view.id, id: element.id, target: 'participant' });
						close?.();
						return undefined;
					}, { icon: Codicon.remove });
				} else {
					const label = view.kind === 'state' ? element.kind === 'state' ? localize('specsplice.state.removeState', "Remove State from Diagram") : localize('specsplice.state.removeContext', "Remove Element from Diagram") : removeFromDiagram;
					this.menu.action(diagram, label, () => excludeFromView(view.id), { icon: Codicon.remove });
				}
			}
			const danger = this.menu.section(manage, localize('specsplice.inspector.deleteFromSystem', "Delete from System"), { tone: 'danger', compact: true, description: localize('specsplice.inspector.deleteElementHelp', "Affects every diagram containing this element.") });
			this.menu.action(danger, localize('specsplice.deleteElement', "Delete Element"), () => this.commandService.executeCommand('specsplice.deleteElement'), { kind: 'destructive', icon: Codicon.trash });
		}
	}

	private renderElementArchitecture(architecture: HTMLElement, model: SemanticModel, element: SemanticElement, owner: string | undefined, view: ModelView | undefined, interaction: boolean, scenario: boolean): void {
		if (this.project.editable) {
			if (model.version === 4 || model.version === 5) { this.menu.action(architecture, localize('specsplice.blueprint.edit', "Edit Blueprint"), () => this.commandService.executeCommand('specsplice.blueprint', element.id), { icon: Codicon.edit, emphasis: 'primary' }); }
			else { this.menu.action(architecture, localize('specsplice.notation.parent', "Change Boundary or Parent"), () => this.commandService.executeCommand('specsplice.parent', element.id), { icon: Codicon.organization, emphasis: 'primary' }); }
		}
		this.menu.info(architecture, localize('specsplice.inspector.parent', "Boundary / Parent"), owner ?? localize('specsplice.inspector.noParent', "Not Declared"), Codicon.organization);
		if (model.version === 4 || model.version === 5) {
			if (this.project.editable) {
				const edit = this.menu.disclosure(architecture, localize('specsplice.inspector.editArchitecture', "Edit Architecture"), `element-architecture:${element.id}`, { icon: Codicon.edit });
				for (const property of specificationEditors(model, element.id)) { this.menu.action(edit, property.label, () => this.commandService.executeCommand('specsplice.blueprint', element.id, property.mode), { id: `property:${property.mode}:${element.id}`, icon: Codicon.edit }); }
			}
			const generation = this.menu.disclosure(architecture, localize('specsplice.properties.generation', "Code Generation"), `element-generation:${element.id}`, { icon: Codicon.code });
			if (this.project.editable) {
				this.menu.action(generation, localize('specsplice.predicate.edit', "Edit Pure Predicate"), () => this.commandService.executeCommand('specsplice.predicate', element.id), { icon: Codicon.symbolMethod });
				this.menu.action(generation, localize('specsplice.task.preview', "Structural AI Context Preview"), () => this.commandService.executeCommand('specsplice.prepareStructuralContext'), { icon: Codicon.search });
			}
			const readiness = this.project.readiness(element.id);
			this.controls.renderOnOpen(generation, () => {
				if (this.project.taskPreview) { renderModelTaskPreview(generation, this.project.taskPreview, this.controls); }
				for (const diagnostic of readiness.diagnostics) {
					const label = readinessDiagnosticMessage(model, diagnostic);
					if (this.project.editable) {
						const route = readinessEditor(diagnostic);
						this.menu.action(generation, label, () => this.commandService.executeCommand(route.command, diagnostic.object?.id ?? element.id, route.mode), { id: `readiness:${diagnostic.code}:${diagnostic.object?.id}:${diagnostic.field}`, icon: Codicon.warning });
					} else { this.host.paragraph(generation, label); }
				}
			});
			if (this.project.editable) {
				const technical = this.menu.disclosure(architecture, localize('specsplice.properties.technical', "Technical Details"), `element-technical:${element.id}`, { icon: Codicon.fileCode });
				this.menu.action(technical, localize('specsplice.openModelSource', "Edit Model Specification"), () => this.commandService.executeCommand('specsplice.openModelSource'), { icon: Codicon.fileCode });
			}
			renderBlueprintDetails(architecture, model, element.id, this.controls, (viewId, elementId) => { this.project.showDiagram(viewId); this.project.selectElement(elementId); }, id => this.project.inspectElement(id), readiness);
		}
		const relations = model.semantics.relations.filter(relation => relation.from === element.id || relation.to === element.id);
		const relationships = this.menu.section(architecture, localize('specsplice.inspector.relationships', "Relationships"), { compact: true });
		if (!relations.length) { dom.append(relationships, dom.$('p.specsplice-inspector-empty')).textContent = localize('specsplice.inspector.noRelationships', "No relationships declared."); }
		for (const relation of relations) { this.renderElementRelation(relationships, model, element, relation, view, interaction, scenario); }
	}

	private manage(parent: HTMLElement, id: string, label: string): HTMLElement {
		const body = this.menu.disclosure(parent, localize('specsplice.inspector.manage', "Manage"), id, { icon: Codicon.settingsGear });
		body.parentElement!.firstElementChild!.setAttribute('aria-label', label);
		return body;
	}

	private renderMembers(parent: HTMLElement, element: SemanticElement, model: SemanticModel): void {
		const members = element.details?.members ?? [];
		if (!members.length) { dom.append(parent, dom.$('p.specsplice-inspector-empty')).textContent = localize('specsplice.inspector.noMembers', "No attributes or methods declared."); return; }
		const table = dom.append(parent, dom.$<HTMLTableElement>('table.specsplice-inspector-members', { 'aria-label': localize('specsplice.notation.members', "Attributes and Methods") }));
		const heading = dom.append(dom.append(table, dom.$('thead')), dom.$('tr'));
		for (const label of [localize('specsplice.name', "Name"), localize('specsplice.inspector.type', "Type"), localize('specsplice.properties', "Properties")]) { dom.append(heading, dom.$('th', { scope: 'col' })).textContent = label; }
		const body = dom.append(table, dom.$('tbody'));
		const keys = { none: '', primary: localize('specsplice.notation.pk', "Primary Key"), foreign: localize('specsplice.notation.fk', "Foreign Key"), unique: localize('specsplice.notation.unique', "Unique Key") };
		for (const member of members) {
			const row = dom.append(body, dom.$('tr'));
			dom.append(row, dom.$('th', { scope: 'row' })).textContent = member.kind === 'method' ? localize('specsplice.inspector.methodName', "{0}()", member.name) : member.name;
			const typeName = (model.version === 4 || model.version === 5) ? model.foundation.types.find(type => type.id === member.typeId)?.name : undefined;
			dom.append(row, dom.$('td')).textContent = typeName || member.type || localize('specsplice.inspector.unspecified', "Not Specified");
			const metadata = dom.append(row, dom.$('td.specsplice-inspector-member-properties'));
			if (member.key !== 'none') { dom.append(metadata, dom.$('span.specsplice-inspector-member-key')).textContent = keys[member.key]; }
			dom.append(metadata, dom.$('span')).textContent = member.required ? localize('specsplice.field.required', "Required") : localize('specsplice.field.optional', "Optional");
			if (model.version >= 4) {
				dom.append(metadata, dom.$('span')).textContent = member.nullable?.state === 'known' ? member.nullable.value === true ? localize('specsplice.notation.null', "Null Allowed") : localize('specsplice.notation.notNull', "Non-null Value") : localize('specsplice.inspector.nullabilityUnknown', "Nullability Unknown");
			}
		}
	}

	private renderBehavior(parent: HTMLElement, model: SemanticModel, element: SemanticElement): void {
		if (this.project.editable) { this.menu.action(parent, localize('specsplice.editBehavior', "Edit Behavioral Contract"), () => this.commandService.executeCommand('specsplice.behavior'), { icon: Codicon.symbolMethod, emphasis: 'primary' }); }
		const behavior = element.behavior;
		if (!behavior || ![behavior.inputs, behavior.outputs, behavior.preconditions, behavior.postconditions, behavior.errors, behavior.permissions, behavior.acceptanceCriteria].some(entries => entries.length)) {
			dom.append(parent, dom.$('p.specsplice-inspector-empty')).textContent = localize('specsplice.inspector.noBehavior', "No behavioral declarations yet.");
		} else {
			this.host.paragraph(parent, localize('specsplice.behavior.intent', "Contract declarations describe expected behavior."));
			if (behavior.inputs.length) {
				const inputs = this.menu.section(parent, localize('specsplice.behavior.inputs', "Inputs"), { compact: true });
				for (const field of behavior.inputs) { this.host.paragraph(inputs, localize('specsplice.input', "Input: {0} ({1}), {2}", field.name, field.type, field.required ? localize('specsplice.field.required', "Required") : localize('specsplice.field.optional', "Optional"))); }
			}
			if (behavior.outputs.length) {
				const outputs = this.menu.section(parent, localize('specsplice.behavior.outputs', "Outputs"), { compact: true });
				for (const field of behavior.outputs) { this.host.paragraph(outputs, localize('specsplice.output', "Output: {0} ({1}), {2}", field.name, field.type, field.required ? localize('specsplice.field.required', "Required") : localize('specsplice.field.optional', "Optional"))); }
			}
			if (behavior.preconditions.length || behavior.postconditions.length) {
				const conditions = this.menu.section(parent, localize('specsplice.inspector.conditions', "Conditions"), { compact: true });
				for (const condition of behavior.preconditions) { this.host.paragraph(conditions, localize('specsplice.precondition', "Precondition: {0}", condition)); }
				for (const condition of behavior.postconditions) { this.host.paragraph(conditions, localize('specsplice.postcondition', "Postcondition: {0}", condition)); }
			}
			if (behavior.errors.length) {
				const errors = this.menu.section(parent, localize('specsplice.behavior.errors', "Errors"), { compact: true });
				for (const error of behavior.errors) { this.host.paragraph(errors, localize('specsplice.behavior.error', "Error {0}: {1}", error.code, error.description)); }
			}
			if (behavior.permissions.length) {
				const permissions = this.menu.section(parent, localize('specsplice.inspector.permissions', "Permissions"), { compact: true });
				for (const permission of behavior.permissions) { this.host.paragraph(permissions, localize('specsplice.permission', "Authorization: {0} · {1}", model.semantics.elements.find(element => element.id === permission.actorId)?.name ?? permission.actorId, permission.capability)); }
			}
			if (behavior.acceptanceCriteria.length) {
				const criteria = this.menu.section(parent, localize('specsplice.inspector.criteria', "Acceptance Criteria"), { compact: true });
				for (const criterion of behavior.acceptanceCriteria) { this.host.paragraph(criteria, localize('specsplice.acceptance', "Given {0}, when {1}, then {2}.", criterion.given, criterion.when, criterion.then)); }
			}
		}
		renderRecordedEvidence(parent, model, element.id, this.controls);
	}

	private renderElementRelation(parent: HTMLElement, model: SemanticModel, element: SemanticElement, relation: SemanticRelation, view: ModelView | undefined, interaction: boolean, scenario: boolean): void {
		const elements = getNavigationElements(model);
		const from = elements.get(relation.from)!, to = elements.get(relation.to)!;
		const label = localize('specsplice.relation', "{0} → {1}: {2}", from.name, to.name, relation.name || relation.kind);
		const detail = this.menu.disclosure(parent, relation.name || relationLabels[relation.kind], `relation-actions:${relation.id}`, { icon: Codicon.link, description: localize('specsplice.inspector.relationEndpoints', "{0} → {1}", from.name, to.name) });
		if (this.project.editable) {
			const edit = this.menu.section(detail, localize('specsplice.inspector.edit', "Edit"), { compact: true });
			if (relation.kind === 'transition') { this.menu.action(edit, localize('specsplice.state.editEvent', "Edit Transition Event"), () => this.commandService.executeCommand('specsplice.renameRelation', relation.id), { id: `event:${relation.id}`, icon: Codicon.symbolEvent }); }
			this.menu.action(edit, localize('specsplice.editCondition', "Edit Condition"), () => this.commandService.executeCommand('specsplice.condition', relation.id), { id: `condition:${relation.id}`, icon: Codicon.edit });
			this.menu.action(edit, localize('specsplice.editRelationError', "Edit Relationship Error"), () => this.commandService.executeCommand('specsplice.relationError', relation.id), { id: `error:${relation.id}`, icon: Codicon.warning });
		}
		this.menu.action(detail, label, () => this.host.revealElement(relation.from === element.id ? relation.to : relation.from), { id: `relation:${relation.id}`, kind: 'navigation', icon: Codicon.arrowRight });
		if (relation.condition) { this.menu.info(detail, localize('specsplice.inspector.condition', "Condition"), relation.condition); }
		if (relation.errorCode) { this.menu.info(detail, localize('specsplice.inspector.error', "Error"), relation.errorCode); }
		if (!this.project.editable) { return; }

		if (view && view.relationIds.includes(relation.id) && (scenario || !interaction && (view.kind === 'sequence' || view.kind === 'state'))) {
			const diagram = this.menu.section(detail, localize('specsplice.inspector.inDiagram', "In This Diagram"), { compact: true });
			if (scenario) { this.menu.action(diagram, localize('specsplice.state.removeTransition', "Remove Relationship from Diagram"), () => this.commandService.executeCommand('specsplice.removeRelationFromDiagram', relation.id), { id: `exclude:${relation.id}`, icon: Codicon.remove }); }
			else { this.renderRelationDiagramActions(diagram, model, view, relation); }
		}
		const danger = this.menu.section(detail, localize('specsplice.inspector.deleteFromSystem', "Delete from System"), { tone: 'danger', compact: true });
		this.menu.action(danger, localize('specsplice.deleteRelationship', "Delete Relationship"), () => this.commandService.executeCommand('specsplice.deleteRelation', relation.id), { id: `delete:${relation.id}`, kind: 'destructive', icon: Codicon.trash });
	}

	private renderRelationDiagramActions(parent: HTMLElement, model: SemanticModel, view: ModelView, relation: SemanticRelation): void {
		if (view.kind === 'sequence') {
			const messages = getSequenceDiagram(model, view).messages;
			const index = messages.findIndex(message => message.id === relation.id);
			this.menu.action(parent, localize('specsplice.sequence.earlier', "Move Message Earlier"), () => this.project.edit({ kind: 'sequenceOrder', viewId: view.id, id: relation.id, target: 'message', direction: -1 }), { id: `earlier:${relation.id}`, icon: Codicon.arrowUp }).disabled = index <= 0;
			this.menu.action(parent, localize('specsplice.sequence.later', "Move Message Later"), () => this.project.edit({ kind: 'sequenceOrder', viewId: view.id, id: relation.id, target: 'message', direction: 1 }), { id: `later:${relation.id}`, icon: Codicon.arrowDown }).disabled = index < 0 || index === messages.length - 1;
			this.menu.action(parent, localize('specsplice.sequence.removeMessage', "Remove Message from Diagram"), () => this.project.edit({ kind: 'sequenceRemove', viewId: view.id, id: relation.id, target: 'message' }), { id: `remove-message:${relation.id}`, icon: Codicon.remove });
		} else {
			this.menu.action(parent, localize('specsplice.state.removeTransition', "Remove Relationship from Diagram"), () => this.project.edit({ kind: 'exclude', viewId: view.id, id: relation.id, target: 'relation' }), { id: `exclude:${relation.id}`, icon: Codicon.remove });
		}
	}

	renderRelationProperties(parent: HTMLElement, id: string): void {
		const model = this.project.model;
		const relation = model.semantics.relations.find(relation => relation.id === id);
		if (!relation) { return; }
		parent.setAttribute('aria-label', localize('specsplice.relationshipProperties', "Relationship Properties"));
		parent.classList.add('specsplice-inspector-sheet', 'specsplice-inspector-tabbed');
		this.menu.header(parent, relation.name || relationLabels[relation.kind], relationLabels[relation.kind], Codicon.link);
		const tabHost = dom.append(parent, dom.$('div.specsplice-inspector-tabs'));
		const tabs = this.controls.tabs(tabHost, 'relation-inspector', [
			{ id: 'properties', label: localize('specsplice.properties', "Properties") },
			{ id: 'behavior', label: localize('specsplice.inspector.behavior', "Behavior") },
			{ id: 'architecture', label: localize('specsplice.properties.architecture', "Architecture") }
		]);
		const properties = tabs.panels.get('properties')!, behavior = tabs.panels.get('behavior')!, architecture = tabs.panels.get('architecture')!;
		for (const panel of tabs.panels.values()) { panel.classList.add('specsplice-inspector-tab-content'); }
		const elements = getNavigationElements(model);
		const from = elements.get(relation.from)!, to = elements.get(relation.to)!;
		if (this.project.editable) { this.menu.action(properties, localize('specsplice.notation.editRelation', "Edit Cardinalities and Protocol"), () => this.commandService.executeCommand('specsplice.relationNotation', id), { icon: Codicon.symbolProperty, emphasis: 'primary' }); }
		if (this.project.editable) { this.menu.action(architecture, localize('specsplice.notation.editRelation', "Edit Cardinalities and Protocol"), () => this.commandService.executeCommand('specsplice.relationNotation', id), { id: `relation-protocol:${id}`, icon: Codicon.symbolProperty, emphasis: 'primary' }); }
		this.menu.info(architecture, localize('specsplice.inspector.source', "Source"), from.name, elementIcon(from.kind));
		this.menu.info(architecture, localize('specsplice.inspector.target', "Target"), to.name, elementIcon(to.kind));
		if (this.project.editable) {
			if (relation.kind === 'transition') { this.menu.action(behavior, localize('specsplice.state.editEvent', "Edit Transition Event"), () => this.commandService.executeCommand('specsplice.renameRelation', id), { id: `event:${id}`, icon: Codicon.symbolEvent }); }
			this.menu.action(behavior, localize('specsplice.editCondition', "Edit Condition"), () => this.commandService.executeCommand('specsplice.condition', id), { id: `condition:${id}`, icon: Codicon.edit });
			this.menu.action(behavior, localize('specsplice.editRelationError', "Edit Relationship Error"), () => this.commandService.executeCommand('specsplice.relationError', id), { id: `error:${id}`, icon: Codicon.warning });
		}
		this.menu.info(behavior, localize('specsplice.inspector.condition', "Condition"), relation.condition || localize('specsplice.inspector.noCondition', "No Condition Declared"));
		this.menu.info(behavior, localize('specsplice.inspector.error', "Error"), relation.errorCode || localize('specsplice.inspector.noError', "No Error Assigned"));
		if (relation.kind === 'transition') { this.menu.info(behavior, localize('specsplice.inspector.transitionEvent', "Transition Event"), relation.name || localize('specsplice.inspector.unspecified', "Not Specified")); }

		if (relation.details) {
			for (const [key, label] of [
				['sourceMultiplicity', localize('specsplice.notation.sourceMultiplicity', "Source Multiplicity")],
				['targetMultiplicity', localize('specsplice.notation.targetMultiplicity', "Target Multiplicity")],
				['sourceMember', localize('specsplice.notation.sourceColumn', "Source Attribute / Column")],
				['targetMember', localize('specsplice.notation.targetColumn', "Target Attribute / Column")]
			] as const) { if (relation.details[key]) { this.menu.info(properties, label, relation.details[key]); } }
		} else { dom.append(properties, dom.$('p.specsplice-inspector-empty')).textContent = localize('specsplice.inspector.noRelationNotation', "No cardinalities or attribute mappings declared."); }
		this.menu.info(architecture, localize('specsplice.notation.protocol', "Protocol / Transport"), relation.details?.protocol || localize('specsplice.inspector.unspecified', "Not Specified"));
		if (model.version === 4 || model.version === 5) {
			for (const transport of model.foundation.blueprint?.transports.filter(transport => transport.relationId === id) ?? []) { this.host.paragraph(architecture, localize('specsplice.blueprint.transportDetails', "Transport: {0} · Payload: {1} · Schema: {2} · Version: {3}", transport.protocol, transport.format, model.foundation.types.find(type => type.id === transport.schemaTypeId)?.name ?? '', transport.schemaVersion)); }
		}
		const footer = dom.append(parent, dom.$('footer.specsplice-inspector-footer'));
		if (this.project.editable) { this.menu.action(footer, localize('specsplice.context.editRelation', "Edit Relationship…"), () => this.commandService.executeCommand('specsplice.editRelation', id), { icon: Codicon.edit, emphasis: 'primary' }); }
		const explore = this.menu.section(footer, localize('specsplice.inspector.explore', "Explore"), { compact: true });
		for (const endpoint of [{ element: from, role: 'source', label: localize('specsplice.inspector.source', "Source") }, { element: to, role: 'target', label: localize('specsplice.inspector.target', "Target") }]) { this.menu.action(explore, endpoint.element.name, () => this.host.revealElement(endpoint.element.id), { id: `relationship-${endpoint.role}:${id}`, kind: 'navigation', icon: elementIcon(endpoint.element.kind), description: endpoint.label }); }
		if (this.project.editable) {
			const manage = this.manage(footer, `relation-manage:${id}`, localize('specsplice.inspector.moreRelationActions', "More Relationship Actions"));
			const view = this.project.activeView;
			const scenario = view && getEditableScenario(model, view);
			if (view?.relationIds.includes(id) && (scenario || !getProjectedInteraction(model, view))) {
				const diagram = this.menu.section(manage, localize('specsplice.inspector.inDiagram', "In This Diagram"), { compact: true });
				if (!scenario && (view.kind === 'sequence' || view.kind === 'state')) { this.renderRelationDiagramActions(diagram, model, view, relation); }
				else { this.menu.action(diagram, localize('specsplice.state.removeTransition', "Remove Relationship from Diagram"), () => this.project.edit({ kind: 'exclude', viewId: view.id, id, target: 'relation' }), { id: `exclude:${id}`, icon: Codicon.remove }); }
			}
			const danger = this.menu.section(manage, localize('specsplice.inspector.deleteFromSystem', "Delete from System"), { tone: 'danger', compact: true, description: localize('specsplice.inspector.deleteRelationHelp', "Removes this relationship from every diagram.") });
			this.menu.action(danger, localize('specsplice.deleteRelationship', "Delete Relationship"), () => this.commandService.executeCommand('specsplice.deleteRelation', id), { id: `delete:${id}`, kind: 'destructive', icon: Codicon.trash });
		}
	}

	constructor(
		private readonly host: SpecspliceInspectorHost,
		private readonly controls: SpecspliceControls,
		private readonly project: SpecspliceProjectService,
		private readonly code: ISpecspliceCodeService,
		private readonly commandService: ICommandService
	) { this.menu = new SpecspliceActionMenu(controls); }
}
