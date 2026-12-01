import './media/specspliceCodebaseExploration.css';
import * as dom from '../../../../base/browser/dom.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { Disposable, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { type ThemeIcon } from '../../../../base/common/themables.js';
import { localize } from '../../../../nls.js';
import { featureCodeProfiles, parseFeatureCodeCases, type FeatureCodeGenerationRun } from '../common/featureCodeGeneration.js';
import { type ISpecspliceAiService } from './specspliceAiService.js';
import { type SpecspliceControls } from './specspliceControls.js';
import { SpecspliceEditingWizard } from './specspliceEditingWizard.js';
import { renderSpecspliceErrorNotice } from './specspliceErrorNotice.js';
import { describeSpecspliceError } from './specspliceErrors.js';
import { SpecspliceFormDialog } from './specspliceFormDialog.js';
import { prependSpecspliceIcon } from './specspliceIcons.js';
import { type SpecspliceProjectService } from './specspliceProjectService.js';

export function hasFeatureCodeReview(run: FeatureCodeGenerationRun | undefined): boolean {
	return !!run?.reviewId && ['ready', 'verified', 'failed', 'applied', 'undone', 'interrupted'].includes(run.status);
}

function featureCodeStatus(run: FeatureCodeGenerationRun, busy: boolean): string {
	switch (run.status) {
		case 'prepared': return localize('specsplice.featureCode.prepared', "Feature Plan Ready");
		case 'generating': {
			if (!busy) { return localize('specsplice.featureCode.interrupted', "Generation Paused · Checkpoint Saved"); }
			const feature = run.tasks.find(task => task.status !== 'ready');
			return feature ? localize('specsplice.featureCode.generatingFeature', "Preparing Code · {0}", feature.name) : localize('specsplice.featureCode.generating', "Preparing Code");
		}
		case 'waitingUser': return localize('specsplice.featureCode.waiting', "A Feature Needs Your Input");
		case 'ready': return localize('specsplice.featureCode.ready', "Changes Ready for Review · Verification Required");
		case 'verified': return run.files.length ? localize('specsplice.featureCode.verified', "Verification Passed · Ready to Apply") : localize('specsplice.featureCode.verifiedUnchanged', "Verification Passed · No File Changes");
		case 'failed': return run.verification ? localize('specsplice.featureCode.verificationFailed', "Verification Failed · Application Blocked") : localize('specsplice.featureCode.failed', "Code Generation Needs Attention");
		case 'applied': return localize('specsplice.featureCode.applied', "Changes Applied Locally");
		case 'undone': return localize('specsplice.featureCode.undone', "Local Changes Undone");
		case 'interrupted': return localize('specsplice.featureCode.interrupted', "Generation Paused · Checkpoint Saved");
	}
}

function taskStatus(status: FeatureCodeGenerationRun['tasks'][number]['status']): string {
	switch (status) {
		case 'pending': return localize('specsplice.featureCode.taskPending', "Pending");
		case 'running': return localize('specsplice.featureCode.taskRunning', "Preparing");
		case 'ready': return localize('specsplice.featureCode.taskReady', "Prepared");
		case 'waitingUser': return localize('specsplice.featureCode.taskWaiting', "Needs Input");
		case 'failed': return localize('specsplice.featureCode.taskFailed', "Needs Attention");
	}
}

function profileLabel(profile: { language: string; runtime: string; framework: string | null }): string {
	return localize('specsplice.featureCode.stackValue', "{0} · {1} · {2}", profile.language, profile.runtime, profile.framework ?? localize('specsplice.featureCode.noFramework', "No Framework"));
}

function reviewStage(run: FeatureCodeGenerationRun, busy: boolean) {
	switch (run.status) {
		case 'ready': return {
			title: localize('specsplice.featureCode.reviewReady', "Changes Ready for Review"),
			description: localize('specsplice.featureCode.reviewRequiresVerification', "Run verification before applying the changes."),
			icon: Codicon.checklist, tone: 'active'
		};
		case 'verified': return {
			title: localize('specsplice.featureCode.reviewVerified', "Verification Passed"),
			description: run.files.length ? localize('specsplice.featureCode.reviewReadyToApply', "Ready to apply to the local project.") : localize('specsplice.featureCode.reviewUnchanged', "No file changes to apply."),
			icon: Codicon.pass, tone: 'success'
		};
		case 'failed': return {
			title: run.verification ? localize('specsplice.featureCode.reviewVerificationFailed', "Verification Failed") : featureCodeStatus(run, busy),
			description: run.verification ? localize('specsplice.featureCode.reviewApplyBlocked', "Verification must pass before you can apply the changes.") : undefined,
			icon: Codicon.warning, tone: 'attention'
		};
		case 'applied': return { title: featureCodeStatus(run, busy), icon: Codicon.check, tone: 'success' };
		case 'interrupted': return {
			title: localize('specsplice.featureCode.reviewPaused', "Generation Paused"),
			description: localize('specsplice.featureCode.reviewCheckpoint', "A checkpoint was saved for recovery."),
			icon: Codicon.history, tone: 'attention'
		};
		default: return { title: featureCodeStatus(run, busy), icon: Codicon.info, tone: 'ready' };
	}
}

/** User-facing setup and review for the staged AI code workflow. */
export class SpecspliceFeatureCodeGeneration extends Disposable {
	private readonly dialog = this._register(new MutableDisposable<SpecspliceEditingWizard | SpecspliceFormDialog>());
	private configuring = false;

	constructor(private readonly project: SpecspliceProjectService, private readonly ai: ISpecspliceAiService, private readonly container: () => HTMLElement) { super(); }

	async configure(): Promise<void> {
		const modelUri = this.project.modelUri?.toString();
		if (this.configuring || this.dialog.value || !modelUri) { return; }
		this.configuring = true;
		try {
			const setup = await this.ai.inspectCodeGeneration();
			if (!setup || this._store.isDisposed || this.project.modelUri?.toString() !== modelUri) { return; }
			const version = this.project.documentVersion;
			if (setup.supportProblem) { throw new Error(setup.supportProblem); }
			if (!setup.profiles.length) { throw new Error(localize('specsplice.featureCode.noProfile', "No supported code generation stack was found for this project.")); }
			const title = setup.mode === 'create' ? localize('specsplice.featureCode.generate', "Generate Code from Diagrams") : localize('specsplice.featureCode.prepareReviewed', "Prepare Reviewed Code Changes");
			const context = localize('specsplice.featureCode.destination', "{0} · Destination: {1}", this.project.model.name, this.project.projectRoot?.fsPath ?? modelUri);
			const features = this.project.model.semantics.elements.filter(element => element.kind === 'feature' && (!setup.featureIds || setup.featureIds.includes(element.id)));
			if (!features.length) { throw new Error(localize('specsplice.featureCode.noFeatures', "Add a feature with a diagram before preparing code.")); }
			const profiles = setup.profiles.map(profile => ({ id: profile.id, label: profileLabel(profile) }));
			const choices = features.map(feature => ({ id: feature.id, label: feature.name, description: feature.description, picked: true }));
			const wizard = this.dialog.value = new SpecspliceEditingWizard(this.container(), title);
			const request = await wizard.run(title, context, async () => {
				const profile = await wizard.pick(profiles, {
					title: setup.mode === 'create' ? localize('specsplice.featureCode.chooseStack', "Choose Stack") : localize('specsplice.featureCode.confirmStack', "Confirm Project Stack"),
					prompt: localize('specsplice.featureCode.chooseStackHint', "The stack sets the language, runtime and framework for this generation."),
					activeItem: profiles.find(profile => profile.id === setup.defaultProfileId) ?? profiles[0]
				});
				if (!profile) { return; }
				const selected = await wizard.pick(choices, {
					title: localize('specsplice.featureCode.chooseFeatures', "Select Features"),
					prompt: localize('specsplice.featureCode.chooseFeaturesHint', "Choose at least one feature. Specsplice prepares each in order and reuses the shared code already staged."),
					canPickMany: true,
					requireSelection: true
				});
				if (!selected?.length) { return; }
				const intent = await wizard.input({ title: localize('specsplice.featureCode.intent', "Implementation Notes"), prompt: localize('specsplice.featureCode.intentHint', "Optional. Describe constraints or preferences for this generation."), validateInput: async value => value.length > 4000 ? localize('specsplice.featureCode.intentLength', "Enter up to 4,000 characters.") : undefined });
				if (intent === undefined) { return; }
				const featureIds = selected.map(feature => feature.id);
				const casesText = await wizard.input({
					title: localize('specsplice.featureCode.testCases', "Independent Verification Cases"),
					prompt: localize('specsplice.featureCode.testCasesHint', "Enter known inputs and expected results as version 1 JSON, or leave this blank to use .ordito/feature-code-cases.json. Selected feature IDs: {0}.", featureIds.join(', ')),
					placeHolder: JSON.stringify({ version: 1, cases: [{ id: 'example', featureId: featureIds[0], input: {}, expected: {} }] }, null, 2),
					multiline: true,
					summarize: value => value.trim() ? localize('specsplice.featureCode.enteredCases', "Use Entered Cases") : localize('specsplice.featureCode.projectCases', "Use Project Cases"),
					validateInput: async value => {
						if (!value.trim()) { return; }
						try {
							const cases = parseFeatureCodeCases(value);
							if (featureIds.some(id => !cases.some(test => test.featureId === id))) { return localize('specsplice.featureCode.caseCoverage', "Include a case for each selected feature, or leave this field blank to use the project file."); }
						} catch { return localize('specsplice.featureCode.invalidCases', "Enter a version 1 JSON object with a cases array. Each case needs a unique id, a featureId, an input and an expected result."); }
						return undefined;
					}
				});
				if (casesText === undefined) { return; }
				return { profileId: profile.id, featureIds, intent: intent.trim() || undefined, ...(casesText.trim() ? { cases: parseFeatureCodeCases(casesText) } : {}) };
			}, {
				heading: localize('specsplice.featureCode.reviewSetup', "Review Code Generation"),
				help: localize('specsplice.featureCode.reviewSetupHint', "Specsplice prepares these features in a staging area. You review the files, run verification and apply the changes from Code."),
				confirm: localize('specsplice.featureCode.prepare', "Prepare Code Changes")
			});
			if (!request) { return; }
			if (this.project.modelUri?.toString() !== modelUri || this.project.documentVersion !== version) { throw new Error(localize('specsplice.featureCode.modelChanged', "The model changed during setup. Open code generation again for the current model.")); }
			await this.ai.prepareCodeGeneration(request);
		} finally { this.dialog.clear(); this.configuring = false; }
	}

	async clarify(): Promise<void> {
		const run = this.ai.codeGeneration;
		if (this.dialog.value || !run?.questions?.length) { return; }
		const dialog = this.dialog.value = new SpecspliceFormDialog(this.container(), { title: localize('specsplice.featureCode.clarify', "Answer Clarifications"), description: localize('specsplice.featureCode.clarifyHint', "Answer these questions to resume the current feature."), confirmLabel: localize('specsplice.featureCode.resume', "Resume Generation") });
		try {
			const questions = dom.append(dialog.body, dom.$('ul'));
			for (const question of run.questions) { dom.append(questions, dom.$('li')).textContent = question; }
			const input = dialog.text(dialog.body, localize('specsplice.featureCode.answer', "Answer"), undefined, { multiline: true, required: true });
			const answer = await dialog.open(() => input.value.trim());
			if (answer && this.ai.codeGeneration?.id === run.id) { await this.ai.resumeCodeGeneration(answer); }
		} finally { this.dialog.clear(); }
	}

	renderProgress(parent: HTMLElement, run: FeatureCodeGenerationRun | undefined, controls: SpecspliceControls, busy: boolean): void {
		if (this.ai.codeGenerationProblem) { renderSpecspliceErrorNotice(parent, describeSpecspliceError(this.ai.codeGenerationProblem, 'ai', this.project.model), controls); }
		if (!run) { return; }
		dom.append(parent, dom.$('p.specsplice-code-status', { role: 'status' })).textContent = featureCodeStatus(run, busy);
		if (busy && run.status === 'generating') { controls.button(parent, localize('specsplice.featureCode.stop', "Stop Generation"), () => this.ai.cancelCodeGeneration(), 'feature-code-stop'); }
		if (!run.tasks.length) { return; }
		const details = controls.details(parent, localize('specsplice.featureCode.progressDetails', "Feature Progress"), 'feature-code-progress');
		const list = dom.append(details, dom.$('ol'));
		for (const task of run.tasks) {
			const item = dom.append(list, dom.$('li'));
			item.textContent = localize('specsplice.featureCode.taskRow', "{0} · {1}", task.name, taskStatus(task.status));
			for (const gap of task.gaps) { dom.append(item, dom.$('p')).textContent = gap; }
		}
	}

	renderReview(parent: HTMLElement, run: FeatureCodeGenerationRun, controls: SpecspliceControls, busy: boolean, close: () => void): HTMLElement {
		const title = localize('specsplice.featureCode.reviewTitle', "AI Code Review");
		const section = dom.append(parent, dom.$('section.specsplice-structural-review.specsplice-explore.specsplice-feature-code-review', { 'aria-label': title }));
		const header = dom.append(section, dom.$('header.specsplice-explore-header'));
		const identity = dom.append(header, dom.$('div.specsplice-explore-identity'));
		prependSpecspliceIcon(dom.append(identity, dom.$('span.specsplice-explore-project-icon')), Codicon.codeReview);
		dom.append(dom.append(identity, dom.$('div.specsplice-explore-heading')), dom.$('h1')).textContent = title;

		const action = (container: HTMLElement, label: string, icon: ThemeIcon, run: () => void | Promise<void>, id: string, primary = false) => {
			const button = controls.button(container, label, run, id);
			button.classList.add('specsplice-explore-button');
			button.classList.toggle('specsplice-primary-action', primary);
			prependSpecspliceIcon(button, icon);
			return button;
		};
		action(header, localize('specsplice.featureCode.back', "Back to Code"), Codicon.arrowLeft, close, 'feature-code-back');

		const stage = reviewStage(run, busy);
		const card = dom.append(section, dom.$('div.specsplice-explore-card'));
		const stageBody = dom.append(card, dom.$('div.specsplice-explore-stage', { 'data-tone': stage.tone }));
		const stageMain = dom.append(stageBody, dom.$('div.specsplice-explore-stage-main'));
		prependSpecspliceIcon(dom.append(stageMain, dom.$('span.specsplice-explore-stage-icon')), stage.icon);
		const copy = dom.append(stageMain, dom.$('div.specsplice-explore-stage-copy'));
		const status = dom.append(copy, dom.$('div.specsplice-explore-live', { role: 'status' }));
		dom.append(status, dom.$('h2')).textContent = stage.title;
		if (stage.description) {
			dom.append(status, dom.$('p')).textContent = stage.description;
		}
		const toolbar = dom.append(stageBody, dom.$('div.specsplice-explore-actions', { role: 'group', 'aria-label': localize('specsplice.review.actions', "Review Actions") }));
		if (run.status === 'ready' || run.status === 'failed') {
			action(toolbar, localize('specsplice.featureCode.verify', "Run Verification"), Codicon.play, () => this.ai.verifyCodeGeneration(), 'feature-code-verify', true).disabled = busy;
		}
		if (run.status === 'failed' && run.verification?.cases?.some(test => !test.passed)) {
			action(toolbar, localize('specsplice.featureCode.repair', "Repair Failing Features"), Codicon.wrench, () => this.ai.resumeCodeGeneration(), 'feature-code-repair').disabled = busy;
		}
		if (run.status === 'applied') {
			action(toolbar, localize('specsplice.review.undo', "Undo Local Changes"), Codicon.discard, () => this.ai.undoCodeGeneration(), 'feature-code-undo').disabled = busy;
		} else if (run.status === 'interrupted') {
			action(toolbar, localize('specsplice.featureCode.recover', "Recover Code Generation"), Codicon.history, () => this.ai.recoverCodeGeneration(), 'feature-code-recover', true).disabled = busy;
		} else if (run.status !== 'undone' && (run.status !== 'verified' || run.files.length > 0)) {
			const verified = run.status === 'verified' && run.verification?.passed === true;
			action(toolbar, localize('specsplice.review.publish', "Apply to Project"), Codicon.check, () => this.ai.applyCodeGeneration(), 'feature-code-apply', verified).disabled = busy || !verified;
		}

		const target = dom.append(card, dom.$('dl.specsplice-feature-code-context.specsplice-feature-code-target'));
		const destination = dom.append(target, dom.$('div'));
		dom.append(destination, dom.$('dt')).textContent = localize('specsplice.featureCode.localDestination', "Local Destination");
		dom.append(dom.append(destination, dom.$('dd')), dom.$('code')).textContent = run.root;
		const profile = featureCodeProfiles.find(profile => profile.id === run.profileId);
		if (profile) {
			for (const [label, value] of [
				[localize('specsplice.featureCode.language', "Language"), profile.language],
				[localize('specsplice.featureCode.runtime', "Runtime"), profile.runtime],
				[localize('specsplice.featureCode.framework', "Framework"), profile.framework ?? localize('specsplice.featureCode.noFramework', "No Framework")]
			]) {
				const field = dom.append(target, dom.$('div'));
				dom.append(field, dom.$('dt')).textContent = label;
				dom.append(field, dom.$('dd')).textContent = value;
			}
		}

		const body = dom.append(section, dom.$('div.specsplice-review-body.specsplice-feature-code-evidence'));
		if (this.ai.codeGenerationProblem) { renderSpecspliceErrorNotice(body, describeSpecspliceError(this.ai.codeGenerationProblem, 'ai', this.project.model), controls); }
		const model = this.project.model;
		const operationCriteria = model.version === 4 || model.version === 5 ? model.foundation.blueprint?.operations.flatMap(operation => operation.acceptanceCriteria) ?? [] : [];
		const criteria = new Map([...model.semantics.elements.flatMap(element => element.behavior?.acceptanceCriteria ?? []), ...operationCriteria].map(criterion => [criterion.id, criterion.then]));
		const cases = run.verification?.cases ?? [];
		for (const task of run.tasks) {
			const group = dom.append(body, dom.$('section.specsplice-explore-card.specsplice-feature-code-group'));
			const heading = dom.append(group, dom.$('h3'));
			heading.textContent = task.name;
			prependSpecspliceIcon(heading, Codicon.symbolEvent);
			const views = (task.diagramIds ?? []).map(id => model.views.find(view => view.id === id)?.name ?? id);
			const acceptance = (task.criterionIds ?? []).map(id => criteria.get(id) ?? id);
			if (views.length || acceptance.length) {
				const context = dom.append(group, dom.$('dl.specsplice-feature-code-context'));
				for (const [label, values] of [
					[localize('specsplice.featureCode.diagrams', "Diagrams"), views],
					[localize('specsplice.featureCode.acceptanceCriteria', "Acceptance Criteria"), acceptance]
				] as const) {
					if (!values.length) { continue; }
					const field = dom.append(context, dom.$('div'));
					dom.append(field, dom.$('dt')).textContent = label;
					const list = dom.append(dom.append(field, dom.$('dd')), dom.$('ul'));
					for (const value of values) {
						dom.append(list, dom.$('li')).textContent = value;
					}
				}
			}
			if (task.gaps.length) {
				const notes = dom.append(group, dom.$('div.specsplice-feature-code-block'));
				dom.append(notes, dom.$('h4')).textContent = localize('specsplice.featureCode.reviewGaps', "Implementation Notes");
				const list = dom.append(notes, dom.$('ul.specsplice-feature-code-notes'));
				for (const gap of task.gaps) {
					dom.append(list, dom.$('li')).textContent = gap;
				}
			}
			const files = run.files.filter(file => file.featureId === task.id);
			if (files.length) {
				const changes = dom.append(group, dom.$('div.specsplice-feature-code-block'));
				dom.append(changes, dom.$('h4')).textContent = localize('specsplice.featureCode.changedFiles', "Changed Files");
				this.renderFiles(changes, files, controls, busy);
			}
			const featureCases = cases.filter(test => test.featureId === task.id);
			if (featureCases.length) {
				const verification = dom.append(group, dom.$('div.specsplice-feature-code-block'));
				dom.append(verification, dom.$('h4')).textContent = localize('specsplice.featureCode.verificationCases', "Verification Cases");
				const list = dom.append(verification, dom.$('ul.specsplice-explore-views.specsplice-feature-code-cases'));
				for (const test of featureCases) {
					const item = dom.append(list, dom.$('li'));
					const row = dom.append(item, dom.$('div.specsplice-explore-view'));
					dom.append(row, dom.$('code')).textContent = test.id;
					const result = dom.append(row, dom.$('span.specsplice-explore-tag', { 'data-tone': test.passed ? 'success' : 'attention' }));
					result.textContent = test.passed ? localize('specsplice.featureCode.casePassed', "Passed") : localize('specsplice.featureCode.caseFailed', "Failed");
					if (!test.passed && test.message) {
						dom.append(item, dom.$('p')).textContent = test.message;
					}
				}
			}
			if (!files.length && !views.length && !acceptance.length && !task.gaps.length && !featureCases.length) {
				dom.append(group, dom.$('p')).textContent = localize('specsplice.featureCode.noFeatureChanges', "No file changes for this feature.");
			}
		}
		const shared = run.files.filter(file => !file.featureId);
		if (shared.length) {
			const group = dom.append(body, dom.$('section.specsplice-explore-card.specsplice-feature-code-group'));
			const heading = dom.append(group, dom.$('h3'));
			heading.textContent = localize('specsplice.featureCode.sharedFiles', "Shared Project Files");
			prependSpecspliceIcon(heading, Codicon.files);
			this.renderFiles(group, shared, controls, busy);
		}
		if (run.verification?.output) {
			const details = controls.details(body, localize('specsplice.review.results', "Verification Output"), 'feature-code-verification-output');
			const disclosure = details.parentElement!;
			disclosure.classList.add('specsplice-explore-details', 'specsplice-feature-code-output');
			prependSpecspliceIcon(disclosure.querySelector('summary')!, Codicon.chevronRight);
			const output = dom.append(details, dom.$('pre', { tabindex: '0' }));
			output.textContent = run.verification.output;
		}
		return section;
	}

	private renderFiles(parent: HTMLElement, files: FeatureCodeGenerationRun['files'], controls: SpecspliceControls, busy: boolean): void {
		const list = dom.append(parent, dom.$('ul.specsplice-explore-views.specsplice-feature-code-files'));
		for (const file of files) {
			const item = dom.append(list, dom.$('li'));
			const action = file.kind === 'create' ? localize('specsplice.review.create', "Create") : file.kind === 'delete' ? localize('specsplice.review.delete', "Delete") : localize('specsplice.review.modify', "Modify");
			const name = dom.append(item, dom.$('span.specsplice-feature-code-file-name'));
			prependSpecspliceIcon(name, Codicon.fileCode);
			dom.append(name, dom.$('code')).textContent = file.file;
			dom.append(name, dom.$('span.specsplice-explore-tag')).textContent = action;
			const button = controls.button(item, localize('specsplice.featureCode.diff', "Open Diff"), () => this.ai.openCodeGenerationDiff(file.file), `feature-code-diff:${file.file}`);
			button.classList.add('specsplice-explore-button');
			button.setAttribute('aria-label', localize('specsplice.featureCode.diffForFile', "Open Diff for {0}", file.file));
			prependSpecspliceIcon(button, Codicon.diff);
			button.disabled = busy;
		}
	}
}
