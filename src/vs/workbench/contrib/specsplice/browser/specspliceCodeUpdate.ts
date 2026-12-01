import './media/specspliceCodebaseExploration.css';
import * as dom from '../../../../base/browser/dom.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { getDurationString } from '../../../../base/common/date.js';
import { type ThemeIcon } from '../../../../base/common/themables.js';
import { localize } from '../../../../nls.js';
import { type ModelCodeUpdateItem, type ModelCodeUpdateState } from '../common/modelCodeUpdate.js';
import { type SpecspliceControls } from './specspliceControls.js';
import { prependSpecspliceIcon } from './specspliceIcons.js';
import { renderSpecspliceWorkflowSteps } from './specspliceWorkflowSteps.js';

const steps = [
	{ label: localize('specsplice.codeUpdate.step.changes', "Changes"), icon: Codicon.diff },
	{ label: localize('specsplice.codeUpdate.step.update', "Update"), icon: Codicon.code },
	{ label: localize('specsplice.codeUpdate.step.review', "Review"), icon: Codicon.eye }
];

const changeLabels: Record<ModelCodeUpdateItem['kind'], string> = {
	added: localize('specsplice.codeUpdate.change.added', "Added"),
	modified: localize('specsplice.codeUpdate.change.modified', "Modified"),
	removed: localize('specsplice.codeUpdate.change.removed', "Removed")
};

function stageOf(phase: ModelCodeUpdateState['phase']) {
	switch (phase) {
		case 'ready': return { step: 0, title: localize('specsplice.codeUpdate.stage.ready', "Review the saved diagram changes"), icon: Codicon.diff, tone: 'ready' };
		case 'running': return { step: 1, title: localize('specsplice.codeUpdate.stage.running', "Updating the codebase"), icon: Codicon.code, tone: 'active' };
		case 'completed': return { step: 2, title: localize('specsplice.codeUpdate.stage.review', "Review the result"), icon: Codicon.check, tone: 'success' };
		case 'failed': return { step: 1, title: localize('specsplice.codeUpdate.stage.failed', "Codebase update failed"), icon: Codicon.warning, tone: 'attention' };
		case 'cancelled': return { step: 1, title: localize('specsplice.codeUpdate.stage.stopped', "Codebase update stopped"), icon: Codicon.debugStop, tone: 'attention' };
		case 'unavailable': return { step: 0, title: localize('specsplice.codeUpdate.stage.unavailable', "Codebase update unavailable"), icon: Codicon.info, tone: 'ready' };
	}
}

export interface SpecspliceCodeUpdateActions {
	readonly startReason?: string;
	refresh(): Promise<void>;
	start(): Promise<void>;
	stop(): void;
	close(): void;
	openFiles(): Promise<void>;
}

/** Show the saved scope before an AI update, and the implementation summary after it. */
export function renderSpecspliceCodeUpdate(parent: HTMLElement, controls: SpecspliceControls, state: ModelCodeUpdateState, actions: SpecspliceCodeUpdateActions): HTMLElement {
	const title = localize('specsplice.codeUpdate.button', "Update Codebase from Diagrams");
	const running = state.phase === 'running';
	const finished = state.phase === 'completed' || state.phase === 'cancelled' || state.phase === 'failed';
	const stage = stageOf(state.phase);
	const panel = dom.append(parent, dom.$('section.specsplice-explore.specsplice-code-update', { 'aria-label': title }));
	const header = dom.append(panel, dom.$('header.specsplice-explore-header'));
	const identity = dom.append(header, dom.$('div.specsplice-explore-identity'));
	prependSpecspliceIcon(dom.append(identity, dom.$('span.specsplice-explore-project-icon')), Codicon.repo);
	const heading = dom.append(dom.append(identity, dom.$('div.specsplice-explore-heading')), dom.$('h1'));
	heading.textContent = title;
	heading.tabIndex = -1;
	controls.trackFocus('code-update-heading', heading);
	const button = (container: HTMLElement, label: string, icon: ThemeIcon, run: () => void | Promise<void>, id: string, primary = false) => {
		const control = controls.button(container, label, run, id);
		control.classList.add('specsplice-explore-button');
		control.classList.toggle('specsplice-primary-action', primary);
		prependSpecspliceIcon(control, icon);
		return control;
	};
	if (!running) { button(header, localize('specsplice.featureCode.back', "Back to Code"), Codicon.arrowLeft, actions.close, 'code-update-back'); }
	const card = dom.append(panel, dom.$('div.specsplice-explore-card'));
	renderSpecspliceWorkflowSteps(card, localize('specsplice.codeUpdate.steps', "Codebase update stages"), steps, stage.step);
	const body = dom.append(card, dom.$('div.specsplice-explore-stage', { 'data-tone': stage.tone }));
	const content = dom.append(body, dom.$('div.specsplice-explore-stage-main'));
	const glyph = dom.append(content, dom.$('span.specsplice-explore-stage-icon'));
	glyph.classList.toggle('specsplice-explore-stage-icon-running', running);
	prependSpecspliceIcon(glyph, stage.icon);
	const copy = dom.append(content, dom.$('div.specsplice-explore-stage-copy'));
	const live = dom.append(copy, dom.$('div.specsplice-explore-live', { role: 'status' }));
	dom.append(live, dom.$('h2')).textContent = stage.title;
	if (state.phase === 'ready') {
		dom.append(live, dom.$('p')).textContent = localize('specsplice.codeUpdate.writeScope', "The AI uses these saved changes and edits the relevant project files locally.");
	}
	if (state.status) { dom.append(live, dom.$('p')).textContent = state.status; }
	if (state.phase === 'failed') {
		dom.append(live, dom.$('p')).textContent = localize('specsplice.codeUpdate.reviewPartial', "Inspect any local edits before retrying.");
	}
	if (state.durationMs !== undefined && finished) {
		dom.append(live, dom.$('p')).textContent = localize('specsplice.codeUpdate.elapsed', "Elapsed time · {0}", getDurationString(state.durationMs, true));
	}
	const buttons = dom.append(body, dom.$('div.specsplice-explore-actions'));
	if (running) {
		button(buttons, state.stopping ? localize('specsplice.explore.stopping', "Stopping…") : localize('specsplice.codeUpdate.stop', "Stop Update"), Codicon.debugStop, actions.stop, 'code-update-stop').disabled = !!state.stopping;
		dom.append(card, dom.$('progress.specsplice-explore-progress', { 'aria-label': localize('specsplice.codeUpdate.progress', "Codebase update progress") }));
	} else if (state.canRefresh || state.phase === 'ready' || state.phase === 'failed' || state.phase === 'cancelled') {
		const next = state.canRefresh
			? button(buttons, localize('specsplice.codeUpdate.refresh', "Refresh Changes"), Codicon.refresh, actions.refresh, 'code-update-refresh', true)
			: button(buttons, state.phase === 'ready' ? localize('specsplice.codeUpdate.start', "Start Update") : localize('specsplice.codeUpdate.retry', "Retry Update"), Codicon.play, actions.start, 'code-update-start', true);
		if (actions.startReason) {
			next.disabled = true;
			const reason = dom.append(copy, dom.$('p.specsplice-explore-notice', { id: 'specsplice-code-update-disabled' }));
			reason.textContent = actions.startReason;
			next.setAttribute('aria-describedby', reason.id);
		}
	}
	if (finished) { button(buttons, localize('specsplice.codeUpdate.files', "Open Project Files"), Codicon.files, actions.openFiles, 'code-update-files', state.phase === 'completed'); }
	if (state.summary) {
		const result = dom.append(panel, dom.$('section.specsplice-explore-plan-group'));
		dom.append(result, dom.$('h3')).textContent = localize('specsplice.codeUpdate.result', "Implementation Summary");
		dom.append(result, dom.$('p.specsplice-code-update-summary')).textContent = state.summary;
	}
	if (state.changes.length) {
		const section = dom.append(panel, dom.$('section.specsplice-explore-plan-group'));
		dom.append(section, dom.$('h3')).textContent = state.changes.length === 1 ? localize('specsplice.codeUpdate.singleChange', "1 Saved Change") : localize('specsplice.codeUpdate.changeCount', "{0} Saved Changes", state.changes.length);
		const list = dom.append(section, dom.$('ul.specsplice-explore-views'));
		for (const change of state.changes) {
			const item = dom.append(list, dom.$('li'));
			const row = dom.append(item, dom.$('div.specsplice-explore-view'));
			dom.append(row, dom.$('strong')).textContent = change.label;
			dom.append(row, dom.$('span.specsplice-explore-tag')).textContent = changeLabels[change.kind];
			if (change.fields?.length) { dom.append(item, dom.$('p')).textContent = localize('specsplice.codeUpdate.fields', "Changed fields · {0}", change.fields.join(', ')); }
			if (change.preview?.length) {
				const detail = controls.details(item, localize('specsplice.codeUpdate.showValues', "Before and After"), `code-update-change:${state.id}:${change.collection}:${change.id}`);
				for (const entry of change.preview) {
					dom.append(detail, dom.$('strong')).textContent = entry.field;
					const values = dom.append(detail, dom.$('dl.specsplice-code-update-values'));
					for (const [label, value] of [[localize('specsplice.codeUpdate.before', "Before"), entry.before], [localize('specsplice.codeUpdate.after', "After"), entry.after]]) {
						const pair = dom.append(values, dom.$('div'));
						dom.append(pair, dom.$('dt')).textContent = label;
						dom.append(pair, dom.$('dd')).textContent = value || localize('specsplice.codeUpdate.emptyValue', "Empty");
					}
				}
			}
		}
	}
	return panel;
}
