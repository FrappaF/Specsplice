import * as dom from '../../../../base/browser/dom.js';
import { localize } from '../../../../nls.js';
import { ModelView, SemanticModel, SemanticRelation } from '../common/modelTypes.js';
import { specspliceStateRows } from './specspliceStateContent.js';
import { getStateDiagram } from '../common/stateDiagram.js';
import { SpecspliceControls } from './specspliceControls.js';

/** Events and guards remain visible together rather than replacing one another on state edges. */
export function stateTransitionLabel(relation: SemanticRelation): string {
	return [relation.name, relation.condition ? `[${relation.condition}]` : '', relation.errorCode ? localize('specsplice.state.errorLabel', "Error: {0}", relation.errorCode) : ''].filter(Boolean).join(' · ');
}

/** Resource summaries and a native table complement the existing editable graph and accessible reader. */
export function renderSpecspliceState(parent: HTMLElement, model: SemanticModel, view: ModelView, controls: SpecspliceControls, inspect: (id: string) => void, select: (id: string) => void): void {
	if ((model.version === 4 || model.version === 5) && view.stateMachineId) {
		const section = dom.append(parent, dom.$('section.specsplice-state-summary')); section.setAttribute('aria-label', localize('specsplice.states.table', "Executable State Machine"));
		for (const row of specspliceStateRows(model, view.stateMachineId)) { const item = dom.append(section, dom.$('p')); item.dataset.stateId = row.id; if (model.semantics.elements.some(element => element.id === row.id)) { controls.button(item, row.label, () => select(row.id), 'state-executable:' + row.id); } dom.append(item, dom.$('span')).textContent = row.text; }
		return;
	}
	const state = getStateDiagram(model, view);
	const elements = new Map(model.semantics.elements.map(element => [element.id, element]));
	const summary = dom.append(parent, dom.$('section.specsplice-state-summary'));
	summary.setAttribute('aria-label', localize('specsplice.state.summary', "Resource Lifecycles"));
	dom.append(summary, dom.$('p')).textContent = localize('specsplice.state.intent', "Declared states and transitions. Events, conditions and errors describe expected behavior, not observed execution.");
	if (!state.groups.length) { dom.append(summary, dom.$('p')).textContent = localize('specsplice.state.noResource', "Use Add Existing Element in Diagram Options to include a resource before adding its states."); }
	for (const group of state.groups) {
		controls.button(summary, localize('specsplice.state.resource', "Resource: {0}", group.resource.name), () => inspect(group.resource.id), `state-resource:${group.resource.id}`);
		dom.append(summary, dom.$('p')).textContent = localize('specsplice.state.counts', "{0} of {1} declared states visible · {2} visible transitions", group.states.length, group.allStates.length, group.transitions.length);
		const details = controls.details(summary, localize('specsplice.state.table', "Transition Table: {0}", group.resource.name), `transition-table:${group.resource.id}`);
		const wrapper = dom.append(details, dom.$('.specsplice-transition-table-wrap'));
		const table = dom.append(wrapper, dom.$('table.specsplice-transition-table'));
		table.setAttribute('aria-label', localize('specsplice.state.table', "Transition Table: {0}", group.resource.name));
		const headings = dom.append(dom.append(table, dom.$('thead')), dom.$('tr'));
		for (const label of [localize('specsplice.state.from', "From"), localize('specsplice.state.to', "To"), localize('specsplice.state.event', "Event"), localize('specsplice.state.condition', "Condition"), localize('specsplice.state.error', "Error")]) {
			const heading = dom.append(headings, dom.$('th'));
			heading.setAttribute('scope', 'col');
			heading.textContent = label;
		}
		const body = dom.append(table, dom.$('tbody'));
		for (const relation of group.transitions) {
			const row = dom.append(body, dom.$('tr'));
			row.dataset.relationId = relation.id;
			controls.button(dom.append(row, dom.$('td')), elements.get(relation.from)!.name, () => select(relation.from), `state-from:${relation.id}`);
			controls.button(dom.append(row, dom.$('td')), elements.get(relation.to)!.name, () => select(relation.to), `state-to:${relation.id}`);
			for (const value of [relation.name, relation.condition, relation.errorCode]) { dom.append(row, dom.$('td')).textContent = value || localize('specsplice.state.notDeclared', "Not Declared"); }
		}
		if (!group.transitions.length) { dom.append(details, dom.$('p')).textContent = localize('specsplice.state.noTransitions', "No transitions are included for this resource."); }
	}
	if (state.unscopedStates.length) { dom.append(summary, dom.$('p')).textContent = localize('specsplice.state.unscoped', "States without a declared resource: {0}. Their historical data is preserved.", state.unscopedStates.map(element => element.name).join(', ')); }
	if (state.contextElements.length || state.contextRelations.length) { dom.append(summary, dom.$('p')).textContent = localize('specsplice.state.context', "Context: {0} additional elements and {1} relationships. These remain visible in the graph, Properties and Read Diagram.", state.contextElements.length, state.contextRelations.length); }
}
