import * as dom from '../../../../base/browser/dom.js';
import { FileAccess } from '../../../../base/common/network.js';
import { URI } from '../../../../base/common/uri.js';
import { renderSpecspliceErrorNotice } from './specspliceErrorNotice.js';
import { localize } from '../../../../nls.js';
import { type SpecspliceDiagramReview } from './specspliceAiService.js';
import { type SpecspliceControls } from './specspliceControls.js';

interface DiagramReviewActions {
	busy: boolean; current: boolean;
	apply(): void; continue?(): void; refresh(): void; close(): void; technical(): void;
}

/** Explain the publication checks in the same place as the disabled decision. */
function blockedReasons(review: SpecspliceDiagramReview, actions: DiagramReviewActions): string[] {
	const reasons: string[] = [];
	if (actions.busy) { reasons.push(localize('specsplice.review.busy', "An Operation Is Running. Wait for It to Finish Before Applying.")); }
	if (!actions.current) { reasons.push(localize('specsplice.draft.changed', "The Model Changed After This Review. Refresh the Review Before Applying.")); }
	const explain = (value: string): string => {
		if (value.startsWith('projectNotReady:')) { return explain(value.slice('projectNotReady:'.length)); }
		if (value.endsWith(': invalidProposal')) { return localize('specsplice.review.previousInvalid', "An Earlier Draft Is Invalid. Continue Generation to Repair It or Archive It If It Was Replaced."); }
		const [code, ...parts] = value.split(':');
		const id = parts.join(':');
		const name = review.plan?.items.find(item => item.id === id)?.name ?? review.proposal.views.find(view => view.id === id)?.name ?? id;
		switch (code) {
			case 'plannedDiagramIncomplete': return localize('specsplice.review.pendingDiagram', "{0} Is Not Ready. Continue Generation to Complete or Explicitly Exclude It.", name);
			case 'diagramPlanRequired': return localize('specsplice.review.planMissing', "The Diagram Plan Has Not Been Prepared. Continue Generation to Create It.");
			case 'noDiagramDrafts': return localize('specsplice.review.noDrafts', "There Are No Prepared Diagrams to Apply. Continue Generation First.");
			case 'invalidDraft': return localize('specsplice.review.invalidDraft', "A Diagram Draft Needs Correction. Continue Generation to Resolve Its Validation Errors.");
			case 'unplannedDraft': return localize('specsplice.review.unplanned', "A Draft Is Not Linked to the Diagram Plan. Continue Generation to Reconcile the Plan.");
			case 'duplicatePlannedProposal': return localize('specsplice.review.duplicate', "Multiple Planned Diagrams Refer to the Same Draft. Continue Generation to Correct Their Assignments.");
			case 'diagramAuditRequired': return localize('specsplice.review.auditRequired', "Continue Generation to Check the Drafts Against the Codebase.");
			case 'diagramAuditRepairRequired': return localize('specsplice.review.auditRepairRequired', "Continue Generation to Address the Remaining Audit Findings.");
			case 'staleEvidence': case 'staleQuery': case 'staleEvidenceRevision': case 'staleSource': case 'staleSourceRevision': return localize('specsplice.review.staleSources', "Source Files Changed After Analysis. Continue Generation to Refresh Their Evidence, Then Refresh This Review.");
			case 'projectReviewChanged': case 'staleRead': case 'staleModel': case 'staleSemanticRevision': case 'staleProjectReview': return localize('specsplice.review.staleModel', "The Project or Its Drafts Changed. Refresh This Review Before Applying.");
			case 'diagramGeometryInvalid': return localize('specsplice.review.geometry', "{0} Has Overlapping or Invalid Diagram Geometry. Continue Generation to Repair Its Layout.", name);
			case 'semanticIndexRefreshRequired': return localize('specsplice.review.indexChanged', "The Source Index Needs Updating. Update the Code Evidence, Then Continue Generation.");
			case 'missingEvidence': case 'evidenceOutsideScope': return localize('specsplice.review.evidenceMissing', "A Draft Has Missing or Out-of-Scope Source Evidence. Continue Generation to Refresh Its Sources.");
			default: return value;
		}
	};
	if (review.problem) { reasons.push(...review.problem.split(' · ').map(explain)); }
	if (review.proposal.status !== 'ready') {
		for (const diagnostic of review.proposal.diagnostics) {
			if (diagnostic.code === 'contract' && diagnostic.args[0]) { reasons.push(explain(diagnostic.args[0])); }
			else if (diagnostic.code === 'missingReference') { reasons.push(localize('specsplice.review.missingReference', "A Diagram References an Object That Does Not Exist ({0}). Continue Generation to Correct It.", diagnostic.args[0])); }
			else { reasons.push(localize('specsplice.review.validationReason', "A Draft Failed Validation: {0} at {1}. Continue Generation to Correct It.", diagnostic.code, diagnostic.path)); }
		}
		if (!review.proposal.diagnostics.length && !review.problem) { reasons.push(localize('specsplice.review.invalid', "The Draft Has Not Passed Validation. Continue Generation to Correct It, Then Refresh the Review.")); }
	}
	return [...new Set(reasons)];
}

function renderAuditReport(parent: HTMLElement, review: SpecspliceDiagramReview, controls: SpecspliceControls): void {
	const report = review.auditReport;
	if (!report) { return; }
	const section = dom.append(parent, dom.$('section.specsplice-review-coverage'));
	dom.append(section, dom.$('h3')).textContent = localize('specsplice.review.auditReport', "Codebase Audit Report");
	dom.append(section, dom.$('p')).textContent = report.summary;
	if (!report.findings.length) { return; }
	const details = controls.details(section, localize('specsplice.review.auditFindings', "Audit Findings ({0})", report.findings.length), 'diagram-review-audit-findings');
	const list = dom.append(details, dom.$('ul'));
	const categories = {
		missing: localize('specsplice.review.auditMissing', "Missing Coverage"),
		inconsistent: localize('specsplice.review.auditInconsistent', "Inconsistency"),
		duplicate: localize('specsplice.review.auditDuplicate', "Duplicate Identity"),
		improvement: localize('specsplice.review.auditImprovement', "Improvement")
	};
	const sourcesById = new Map(review.sources.map(source => [source.id, source.file]));
	const viewNames = new Map(review.proposal.views.map(view => [view.id, view.name]));
	for (const finding of report.findings) {
		const row = dom.append(list, dom.$('li'));
		dom.append(row, dom.$('strong')).textContent = localize('specsplice.review.auditFinding', "{0} · {1}", categories[finding.category], finding.summary);
		dom.append(row, dom.$('p')).textContent = finding.recommendation;
		dom.append(row, dom.$('p')).textContent = finding.resolution ? localize('specsplice.review.auditResolution', "Draft correction · {0}", finding.resolution) : localize('specsplice.review.auditPending', "Correction pending");
		const views = finding.viewIds.flatMap(id => viewNames.get(id) ?? []);
		const files = [...new Set(finding.evidenceIds.flatMap(id => sourcesById.get(id) ?? []))];
		if (views.length) { dom.append(row, dom.$('p.specsplice-supporting-text')).textContent = localize('specsplice.review.auditViews', "Diagrams · {0}", views.join(', ')); }
		if (files.length) { dom.append(row, dom.$('p.specsplice-supporting-text')).textContent = localize('specsplice.review.auditSources', "Sources · {0}", files.join(', ')); }
	}
}

/** Show the audit and diagram previews alongside the explicit publication decision. */
export function renderSpecspliceDiagramReview(parent: HTMLElement, review: SpecspliceDiagramReview, controls: SpecspliceControls, actions: DiagramReviewActions): HTMLElement {
	const section = dom.append(parent, dom.$('section.specsplice-structural-review.specsplice-diagram-review'));
	section.setAttribute('aria-label', localize('specsplice.explore.review', "Review Diagram Draft"));
	dom.append(section, dom.$('h2')).textContent = review.projectReviewId ? localize('specsplice.explore.projectReview', "Project Diagram Review") : review.proposal.views.map(view => view.name).join(', ') || localize('specsplice.explore.review', "Review Diagram Draft");
	const reasons = blockedReasons(review, actions);
	const ready = review.proposal.status === 'ready' && actions.current && !review.problem;
	const toolbar = dom.append(section, dom.$('div.specsplice-review-actions'));
	const apply = controls.button(toolbar, review.projectReviewId ? localize('specsplice.review.publishAll', "Apply All Changes") : localize('specsplice.review.publish', "Apply to Project"), actions.apply, 'diagram-review-apply');
	apply.disabled = actions.busy || !ready;
	if (ready) { apply.classList.add('specsplice-primary-action'); }
	controls.button(toolbar, localize('specsplice.draft.refresh', "Refresh Review"), actions.refresh, 'diagram-review-refresh').disabled = actions.busy;
	controls.button(toolbar, localize('specsplice.draft.close', "Return to Exploration"), actions.close, 'diagram-review-close').disabled = actions.busy;
	if (reasons.length) {
		const blocked = dom.append(section, dom.$('aside.specsplice-review-blockers'));
		blocked.id = 'specsplice-review-blockers'; blocked.setAttribute('role', 'alert'); apply.setAttribute('aria-describedby', blocked.id);
		blocked.removeAttribute('role');
		renderSpecspliceErrorNotice(blocked, {
			title: localize('specsplice.review.whyBlocked', "Why Applying Is Unavailable"),
			cause: reasons.join('\n'),
			resolution: localize('specsplice.review.correctDraft', "Continue generation to correct the draft, then refresh the review before applying it."),
			details: review.problem
		}, controls);
		if (!ready && actions.continue) { controls.button(blocked, localize('specsplice.explore.continueProject', "Continue Generation"), actions.continue, 'diagram-review-continue').disabled = actions.busy; }
	}
	const body = dom.append(section, dom.$('div.specsplice-review-body'));
	renderAuditReport(body, review, controls);
	const featureSections = new Map<string | undefined, HTMLElement>();
	const features = review.featureCatalog?.features ?? [];
	if (features.length) {
		for (const feature of [{ elementId: undefined, name: localize('specsplice.explore.systemScope', "System Overview") }, ...features.filter(feature => feature.elementId)]) {
			if (!review.proposal.views.some(view => view.featureId === feature.elementId)) { continue; }
			const group = dom.append(body, dom.$('section.specsplice-review-feature'));
			dom.append(group, dom.$('h3')).textContent = feature.name;
			featureSections.set(feature.elementId, group);
		}
	}
	const imagesByView = new Map(review.images.map(image => [image.viewId, image]));
	for (const view of review.proposal.views) {
		const figure = dom.append(featureSections.get(view.featureId) ?? body, dom.$('figure.specsplice-review-preview'));
		dom.append(figure, dom.$('figcaption')).textContent = view.name;
		if (view.spec?.intent) { dom.append(figure, dom.$('p.specsplice-supporting-text')).textContent = view.spec.intent; }
		const image = imagesByView.get(view.id);
		if (image) {
			const previewActions = dom.append(figure, dom.$('div.specsplice-review-preview-actions'));
			const viewport = dom.append(figure, dom.$('div.specsplice-review-preview-viewport'));
			viewport.tabIndex = 0; viewport.setAttribute('role', 'region'); viewport.setAttribute('aria-label', localize('specsplice.draft.preview', "Diagram Preview: {0}", view.name));
			const preview = dom.append(viewport, dom.$<HTMLImageElement>('img'));
			preview.loading = 'lazy';
			preview.decoding = 'async';
			preview.src = FileAccess.uriToBrowserUri(URI.file(image.path)).toString(true);
			preview.alt = localize('specsplice.draft.preview', "Diagram Preview: {0}", view.name);
			const hint = dom.append(previewActions, dom.$('p.specsplice-supporting-text')); hint.hidden = true;
			hint.textContent = localize('specsplice.review.previewScrollHint', "Scroll Within the Preview to Read the Full-Size Diagram. Use Tab and Arrow Keys for Keyboard Navigation.");
			const fullLabel = localize('specsplice.review.previewFullSize', "View Full Size"), fitLabel = localize('specsplice.review.previewFit', "Fit Preview to Width");
			const toggle = controls.button(previewActions, fullLabel, () => {
				const fullSize = viewport.classList.toggle('specsplice-preview-full-size');
				toggle.textContent = fullSize ? fitLabel : fullLabel; toggle.setAttribute('aria-pressed', String(fullSize));
				toggle.setAttribute('aria-label', localize('specsplice.review.previewSizeLabel', "{0}: {1}", fullSize ? fitLabel : fullLabel, view.name));
				hint.hidden = !fullSize;
				if (!fullSize) { viewport.scrollLeft = 0; viewport.scrollTop = 0; }
			}, `preview-size:${view.id}`);
			toggle.setAttribute('aria-pressed', 'false'); toggle.setAttribute('aria-label', localize('specsplice.review.previewSizeLabel', "{0}: {1}", fullLabel, view.name));
			previewActions.insertBefore(toggle, hint);
		} else { dom.append(figure, dom.$('p')).textContent = localize('specsplice.review.previewMissing', "Preview Is Unavailable. Refresh the Review or Continue Generation to Correct the Draft."); }
	}
	const details = controls.details(body, localize('specsplice.review.supportingDetails', "Change Details, Sources and Diagnostics ({0})", review.changes.length), 'diagram-review-details');
	dom.append(details, dom.$('p.specsplice-supporting-text')).textContent = review.projectReviewId ? localize('specsplice.draft.projectLocal', "Applies all reviewed diagrams and their shared model changes together in one local operation. The source code is preserved. This does not commit or push to Git.") : localize('specsplice.draft.local', "Applies this diagram proposal and its dependencies locally. Other drafts remain available. This does not commit or push to Git.");
	if (review.plan) {
		dom.append(details, dom.$('h3')).textContent = localize('specsplice.review.diagramPlan', "Diagram Plan and Exclusions");
		const list = dom.append(details, dom.$('ul'));
		for (const featurePlan of review.featurePlans ?? []) {
			const name = featurePlan.featureId ? features.find(feature => feature.id === featurePlan.featureId)?.name ?? featurePlan.featureId : localize('specsplice.explore.systemScope', "System Overview");
			for (const gap of featurePlan.gaps) { dom.append(list, dom.$('li')).textContent = localize('specsplice.review.groupGap', "{0} · {1}", name, gap); }
		}
		for (const item of review.plan.items) {
			const row = dom.append(list, dom.$('li')); row.textContent = item.name + ' · ' + item.rationale;
			for (const gap of review.tasks?.find(task => task.id === item.id)?.gaps ?? []) { dom.append(row, dom.$('p')).textContent = gap; }
		}
	}
	dom.append(details, dom.$('h3')).textContent = localize('specsplice.review.plan', "Planned Changes");
	const changes = dom.append(details, dom.$('ul.specsplice-draft-changes'));
	for (const change of review.changes.filter(change => ['elements', 'relations', 'views'].includes(change.collection))) {
		const action = change.after === null ? localize('specsplice.review.delete', "Delete") : change.before === null ? localize('specsplice.review.create', "Create") : localize('specsplice.review.modify', "Modify");
		dom.append(changes, dom.$('li')).textContent = localize('specsplice.draft.change', "{0} · {1}", action, change.after?.name ?? change.before?.name ?? localize('specsplice.draft.supportingChange', "Supporting Model Data"));
	}
	dom.append(details, dom.$('h3')).textContent = localize('specsplice.draft.evidence', "Source Evidence");
	const sources = dom.append(details, dom.$('ul'));
	for (const source of review.sources) { dom.append(sources, dom.$('li')).textContent = source.file; }
	dom.append(details, dom.$('h3')).textContent = localize('specsplice.review.coverage', "Coverage and Limits");
	dom.append(details, dom.$('p')).textContent = localize('specsplice.draft.limits', "A diagram describes the reviewed scenario. It does not verify runtime behavior or establish complete coverage of the codebase. Source and model revisions are checked again when applying.");
	const technical = controls.details(details, localize('specsplice.review.technicalDetails', "Technical Details"), 'diagram-review-technical');
	if (review.problem) { dom.append(technical, dom.$('p')).textContent = review.problem; }
	for (const diagnostic of review.proposal.diagnostics) { dom.append(technical, dom.$('p')).textContent = `${diagnostic.code} · ${diagnostic.path} · ${diagnostic.args.join(' · ')}`; }
	for (const source of review.sources) { dom.append(technical, dom.$('p')).textContent = `${source.file} · ${source.start}–${source.end} · ${source.revision}`; }
	controls.button(technical, localize('specsplice.draft.artifact', "Open Complete Review Data"), actions.technical, 'diagram-review-technical-open').disabled = actions.busy;
	return section;
}
