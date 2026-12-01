import { specspliceErrorNotification, describeSpecspliceError } from './specspliceErrors.js';
import { renderSpecspliceErrorNotice } from './specspliceErrorNotice.js';
import { localize } from '../../../../nls.js';
import * as dom from '../../../../base/browser/dom.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { isSourceEvidenceModel } from '../common/modelFoundation.js';
import { ISpecspliceCodeService } from './specspliceCodeService.js';
import { ISpecspliceAiService } from './specspliceAiService.js';
import { SpecspliceProjectService } from './specspliceProjectService.js';
import { SpecspliceControls } from './specspliceControls.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { viewLabels } from './specspliceLabels.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { getDiagramExplorationPhase } from '../common/diagramExplorationState.js';
import { renderSpecspliceCodeActions } from './specspliceCodeActions.js';
import { type SpecspliceFeatureCodeGeneration, hasFeatureCodeReview } from './specspliceFeatureCodeGeneration.js';
import { assertPureProject } from '../common/modelProject.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { type ThemeIcon } from '../../../../base/common/themables.js';
import { SpecspliceActionMenu } from './specspliceActionMenu.js';
import { SpecspliceCodebaseExploration } from './specspliceCodebaseExploration.js';
import { diagramCheckpointTimeoutSetting, diagramExplorationBudgetSetting, getDiagramCheckpointTimeoutMinutes } from '../common/diagramExplorationSettings.js';
import { getProjectDiagramExplorationBudget } from '../common/diagramExplorationBudget.js';

interface SpecspliceWorkflowContentHost {
	paragraph(parent: HTMLElement, content: string): void;
	button(parent: HTMLElement, label: string, action: () => void, id?: string): HTMLButtonElement;
	documentStatus(): string;
	readonly root: HTMLElement;
	showReview(): void;
}

/** Renders AI workflow, settings and secondary tools for the Specsplice editor. */
export class SpecspliceWorkflowContent {
	private group(parent: HTMLElement, title: string, description?: string): HTMLElement {
		const section = dom.append(parent, dom.$('section.specsplice-action-group'));
		dom.append(section, dom.$('h2')).textContent = title;
		if (description) { this.host.paragraph(section, description); }
		return dom.append(section, dom.$('div.specsplice-action-list'));
	}

	renderAiSettings(parent: HTMLElement): void {
		dom.append(parent, dom.$('h1')).textContent = localize('specsplice.ai.settings', "AI Settings");
		if (!this.ai.available || this.configurationService.getValue<boolean>('chat.disableAIFeatures') === true) {
			this.host.paragraph(parent, localize('specsplice.ai.disabled', "AI Features Are Disabled in Settings.")); return;
		}
		const account = this.group(parent, localize('specsplice.ai.account', "Account and Model"), this.ai.connectionStatus);
		for (const [label, action] of [
			[localize('ordito.ai.diagramModel', "Choose Diagram Model"), () => this.ai.chooseDiagramModel()],
			[localize('specsplice.ai.connectButton', "Connect Claude Code or Codex"), () => this.ai.connect()],
			[localize('specsplice.ai.refresh', "Refresh Account and Models"), () => this.ai.refreshConnection()]
		] as const) { this.host.button(account, label, () => action().catch(error => this.notifications.error(specspliceErrorNotification(error, 'ai', this.project.model)))).disabled = this.ai.busy || this.code.busy; }
		const requests = this.group(parent, localize('specsplice.ai.requestSettings', "AI Requests"), this.ai.requestStatus);
		const requestEffort = dom.$('p');
		requestEffort.textContent = this.ai.reasoningEffortStatus(false);
		requests.before(requestEffort);
		this.host.button(requests, localize('specsplice.ai.setRequestEffort', "Set AI Reasoning Effort"), () => this.ai.configureReasoningEffort(false).catch(error => this.notifications.error(specspliceErrorNotification(error, 'ai', this.project.model))), 'ai-reasoning-effort').disabled = this.ai.busy || this.code.busy;
		this.host.paragraph(requests, localize('specsplice.ai.nativeChatEffortHint', "In native chat, use the model picker to set reasoning effort."));
		this.host.button(requests, localize('specsplice.ai.requestBudget', "Configure AI Request Budget"), () => this.ai.configureRequestBudget().catch(error => this.notifications.error(specspliceErrorNotification(error, 'ai', this.project.model)))).disabled = this.ai.busy || this.code.busy;
		this.host.paragraph(requests, localize('specsplice.ai.requestBudgetHint', "Changing This Budget Sends No Request. Project Exploration Has a Separate Budget."));
		const incremental = this.configurationService.getValue<boolean>('specsplice.diagramImport.incremental') !== false;
		const minutes = getDiagramCheckpointTimeoutMinutes(this.configurationService.getValue(diagramCheckpointTimeoutSetting));
		const limit = minutes === 1 ? localize('specsplice.diagram.attemptOneMinute', "1 minute per attempt") : localize('specsplice.diagram.attemptMinutes', "{0} minutes per attempt", minutes);
		const budget = this.group(parent, localize('specsplice.ai.generationSettings', "Diagram Generation"), incremental ? limit : localize('specsplice.ai.generationSettingsHint', "Control How Much Source the Assistant Can Explore While Preparing Diagrams."));
		const diagramEffort = dom.$('p');
		diagramEffort.textContent = this.ai.reasoningEffortStatus(true);
		budget.before(diagramEffort);
		this.host.button(budget, localize('specsplice.ai.setDiagramEffort', "Set Diagram Reasoning Effort"), () => this.ai.configureReasoningEffort(true).catch(error => this.notifications.error(specspliceErrorNotification(error, 'ai', this.project.model))), 'diagram-reasoning-effort').disabled = this.ai.busy || this.code.busy;
		if (incremental) {
			const initial = getProjectDiagramExplorationBudget(this.configurationService.getValue(diagramExplorationBudgetSetting));
			const summary = dom.$('p');
			summary.textContent = localize('specsplice.diagram.defaultBudgetSummary', "New explorations · {0} local tool calls · {1} KiB of tool response data · {2} min · {3} reported turns", initial.maxToolCalls, Math.ceil(initial.maxReadBytes / 1024), Math.ceil(initial.maxDurationMs / 60_000), initial.maxModelTurns);
			budget.before(summary);
			this.host.button(budget, localize('specsplice.diagram.setDefaultBudget', "Set Default Exploration Budget"), () => this.ai.configureDefaultDiagramBudget().catch(error => this.notifications.error(specspliceErrorNotification(error, 'ai', this.project.model))), 'default-exploration-budget');
			this.host.button(budget, localize('specsplice.diagram.setAttemptLimit', "Set Diagram Attempt Time Limit"), () => this.ai.configureDiagramCheckpointTimeout().catch(error => this.notifications.error(specspliceErrorNotification(error, 'ai', this.project.model))), 'diagram-attempt-time-limit');
		}
		this.host.button(budget, localize('specsplice.explore.adjustBudget', "Add Exploration Budget"), () => this.ai.configureDiagramBudget().catch(error => this.notifications.error(specspliceErrorNotification(error, 'ai', this.project.model))), 'add-exploration-budget').disabled = this.ai.busy || this.code.busy || !this.ai.diagramExploration;
		const advanced = this.controls.details(parent, localize('specsplice.ai.advancedSettings', "Advanced · Model Benchmarks"), 'ai-benchmarks');
		for (const [label, action] of [
			[localize('specsplice.ai.benchmarkButton', "Compare AI Models"), () => this.ai.benchmark()],
			[localize('specsplice.ai.reconciliationBenchmarkButton', "Compare Reconciliation Models"), () => this.ai.benchmarkReconciliation()],
			[localize('specsplice.ai.exportButton', "Export Model Benchmark Results"), () => this.ai.exportBenchmark()]
		] as const) { this.host.button(advanced, label, () => action().catch(error => this.notifications.error(specspliceErrorNotification(error, 'ai', this.project.model)))).disabled = this.ai.busy || this.code.busy; }
	}

	renderWorkflow(parent: HTMLElement, surface: 'workspace' | 'history' | 'import' = 'workspace'): void {
		const history = surface === 'history', landing = surface === 'import';
		if (this.ai.structuralProblem) {
			const issue = dom.append(parent, dom.$('section.specsplice-structural-review')); issue.setAttribute('role', 'alert');
			this.host.paragraph(issue, localize('specsplice.review.resolve', "Model and Code Need Review Before Applying")); this.host.paragraph(issue, this.ai.structuralProblem);
			this.host.button(issue, localize('specsplice.review.revise', "Review Specification and Constraints"), () => this.commandService.executeCommand('specsplice.blueprint'));
			this.host.button(issue, localize('specsplice.task.edit', "Tasks and Clarifications"), () => this.commandService.executeCommand('specsplice.taskIntent'));
		}
		const enabled = this.ai.available && this.configurationService.getValue<boolean>('chat.disableAIFeatures') !== true;
		const exploration = this.ai.diagramExploration;
		const context = this.code.context;
		const view = new SpecspliceCodebaseExploration(this.controls, this.ai, this.code);
		if (context && enabled && this.configurationService.getValue<boolean>('specsplice.diagramImport.incremental') !== false && (exploration || context.diagramState === 'index')) {
			if (history || getDiagramExplorationPhase(exploration) !== 'applied') { view.render(parent, exploration, landing); }
			return;
		}
		if (landing) {
			const panel = dom.append(parent, dom.$('section.specsplice-explore'));
			view.renderHeader(panel);
			if (!context) {
				dom.append(panel, dom.$('p', { role: 'status' })).textContent = localize('specsplice.import.readingEvidence', "Preparing source evidence…");
			} else if (!enabled) {
				dom.append(panel, dom.$('p')).textContent = localize('specsplice.import.aiRequired', "Enable AI features to interpret the source into diagrams. The technical index stays available as code evidence.");
			}
		}
		if (!context || !enabled) { return; }
		const progress = this.ai.diagramProgress;
		const pending = progress && progress.status !== 'complete';
		if (context.diagramState === 'index' || pending) {
			const banner = dom.append(parent, dom.$('section.specsplice-workflow'));
			banner.setAttribute('aria-label', localize('specsplice.diagramImport', "Build Diagrams"));
			const active = !!pending && this.ai.generatingDiagrams;
			const started = !!pending && (progress.calls > 0 || progress.completed > 0 || progress.status === 'failed' || progress.status === 'questions');
			const nextDiagram = progress?.plan?.find(item => item.status !== 'complete');
			this.host.paragraph(banner, pending && progress.status === 'plan' ? localize('specsplice.diagramPlanReady', "Diagram Plan Ready · {0} Proposed Views", progress.plan?.length ?? 0) : active && nextDiagram ? localize('specsplice.diagramViewRunning', "Generating {0} · {1} of {2} Diagrams Ready", nextDiagram.name, progress.plan!.filter(item => item.status === 'complete').length, progress.plan!.length) : active ? localize('specsplice.diagramPlanning', "Analyzing Code and Planning Diagrams · {0} of {1} Steps", progress.completed, progress.total) : pending && progress.status === 'failed' ? localize('specsplice.diagramPaused', "Diagram Generation Paused · {0} of {1} Steps Completed", progress.completed, progress.total) : pending && !started ? localize('specsplice.diagramReady', "Ready to Propose Diagrams") : pending ? localize('specsplice.diagramProgress', "Build Diagrams · {0} of {1} Steps Completed · {2}", progress.completed, progress.total, progress.model) : localize('specsplice.indexReady', "Source Evidence Ready · Create Capability and Flow Diagrams with AI"));
			if (pending && progress.plan?.length) {
				const details = this.controls.details(banner, localize('specsplice.diagramPlanDetails', "Diagram Plan and Steps"), 'diagram-plan');
				const list = dom.append(details, dom.$('ol.specsplice-diagram-plan'));
				for (const item of progress.plan) {
					const row = dom.append(list, dom.$('li'));
					const label = dom.append(row, dom.$('span'));
					label.textContent = localize('specsplice.diagramPlanItem', "{0} · {1} · {2}", item.name, viewLabels[item.kind], item.status === 'complete' ? localize('specsplice.diagramStepComplete', "Ready") : active && item === nextDiagram ? localize('specsplice.diagramStepRunning', "Generating") : localize('specsplice.diagramStepPending', "Pending"));
					this.host.paragraph(row, item.intent);
				}
			}

			if (active) {
				const meter = dom.append(banner, dom.$('progress'));
				meter.setAttribute('max', String(progress.total)); meter.setAttribute('value', String(progress.completed));
				meter.setAttribute('aria-label', localize('specsplice.diagramGenerationProgress', "Diagram Generation Progress"));
			} else {
				if (pending && progress.error) { renderSpecspliceErrorNotice(banner, describeSpecspliceError(progress.error, 'ai', this.project.model), this.controls); }
				if (pending && progress.questions.length) { this.host.paragraph(banner, progress.questions.join(' ')); }
				const resume = this.host.button(banner, progress?.status === 'plan' ? localize('specsplice.reviewDiagramPlan', "Review Diagram Plan") : started ? localize('specsplice.resumeDiagrams', "Resume Diagrams") : localize('specsplice.buildDiagrams', "Build Diagrams with AI"), () => (pending ? this.ai.resumeDiagrams() : this.ai.buildDiagrams()));
				resume.disabled = this.ai.busy || this.code.busy; resume.classList.toggle('specsplice-primary-action', started);
				if (pending) {
					const options = this.controls.details(banner, localize('specsplice.diagramJobOptions', "Generation Options"), 'diagram-job-options');
					this.host.button(options, localize('specsplice.restartDiagrams', "Start Again"), () => this.ai.buildDiagrams()).disabled = this.ai.busy || this.code.busy;
				}
			}
		} else if (this.code.changed) {
			const banner = dom.append(parent, dom.$('section.specsplice-workflow'));
			this.host.paragraph(banner, localize('specsplice.sourceChanged', "Code Has Changed. Choose Update Diagrams to Reflect the Changes Here."));
		}
		if ((!history || this.project.model.version === 4 || this.project.model.version === 5) && (this.ai.canApply || this.ai.canVerify)) {
			this.host.button(parent, this.ai.canApply ? localize('specsplice.ai.applyButton', "Apply Verified Changes") : localize('specsplice.ai.verifyButton', "Run Tests"), () => (this.ai.canApply ? this.ai.apply() : this.ai.verify())).disabled = this.ai.busy || this.code.busy || !this.project.editable || this.project.hasStructuralErrors || !this.ai.available || !this.code.available || this.configurationService.getValue<boolean>('chat.disableAIFeatures') === true;
		}
	}

	renderTools(toolbar: HTMLElement): void {
		toolbar.setAttribute('aria-label', localize('specsplice.documentStatus', "Document Status"));
		const status = dom.append(toolbar, dom.$('span.specsplice-sync-status'));
		status.setAttribute('role', 'status'); status.textContent = this.host.documentStatus();
	}

	renderCodeActions(parent: HTMLElement, settings: () => void, reviewActions?: (container: HTMLElement) => void, generation?: { ui: SpecspliceFeatureCodeGeneration; review(): void }): void {
		const busy = this.ai.busy || this.code.busy;
		const reason = this.project.loading || this.project.error ? localize('specsplice.code.waitForProject', "Open a valid project before using code actions.") : busy ? localize('specsplice.operationWait', "Wait for the Active Specsplice Operation to Finish.") : !this.project.editable ? localize('specsplice.generation.readonly', "Open a writable project to prepare code changes.") : this.project.hasStructuralErrors ? localize('specsplice.code.correctModel', "Correct the draft specification in Project Settings first.") : undefined;
		const aiDisabled = this.configurationService.getValue<boolean>('chat.disableAIFeatures') === true;
		const aiReason = reason ?? (aiDisabled ? localize('specsplice.ai.disabled', "AI Features Are Disabled in Settings.") : !this.ai.available ? localize('specsplice.code.aiUnavailable', "Connect an AI provider in AI Settings to prepare code changes.") : undefined);
		const structuralReason = reason ?? (!this.ai.available || !this.code.available ? localize('specsplice.generation.unavailable', "Local code generation and verification are unavailable in this environment.") : !this.project.projectRoot ? localize('specsplice.codeUpdate.saveFirst', "Open or Save a Project Before Updating Its Codebase.") : this.project.model.version !== 4 && this.project.model.version !== 5 ? localize('specsplice.code.executableModel', "This action requires a project with executable behavior. Configure the model in Project Settings.") : undefined);
		let executable = false;
		try { const model = this.project.model; if (model.version === 4 || model.version === 5) { assertPureProject(model); executable = true; } } catch { /* The settings action remains available for incomplete designs. */ }
		const action = (label: string, run: () => Promise<void>, reason?: string) => ({ label, reason, run: () => run().catch(error => this.notifications.error(specspliceErrorNotification(error, 'ai', this.project.model))) });
		const recovery = [
			action(localize('specsplice.pure.resume', "Resume Model Behavior Review"), () => this.ai.structuralResume(), structuralReason),
			action(localize('specsplice.pure.recover', "Recover Model Behavior Publication"), () => this.ai.structuralRecover(), structuralReason),
			action(localize('specsplice.ai.resumeButton', "Resume Implementation"), () => this.ai.resume(), aiReason),
			action(localize('specsplice.ai.recoverButton', "Recover Interrupted Implementation"), () => this.ai.recover(), aiReason),
			action(localize('specsplice.undoSync', "Undo Last Sync"), () => this.commandService.executeCommand('specsplice.undoSync'), reason ?? (!this.code.context ? localize('specsplice.code.noSync', "Open a project linked to a codebase to manage synchronization.") : undefined)),
			action(localize('specsplice.recoverSync', "Recover Sync"), () => this.commandService.executeCommand('specsplice.restoreCodeSnapshot'), reason ?? (!this.code.context ? localize('specsplice.code.noSync', "Open a project linked to a codebase to manage synchronization.") : undefined))
		];
		if (this.project.model.version !== 4 && this.project.model.version !== 5 && !isSourceEvidenceModel(this.project.model)) { recovery.push(action(localize('specsplice.syncProject', "Sync Project"), () => this.code.sync(), reason ?? (!this.code.context ? localize('specsplice.code.noSync', "Open a project linked to a codebase to manage synchronization.") : undefined))); }
		const worktree = this.project.model.version !== 4 && this.project.model.version !== 5 && this.code.context && this.ai.available && !aiDisabled && (this.ai.canApply || this.ai.canVerify) ? {
			...action(this.ai.canApply ? localize('specsplice.ai.applyButton', "Apply Verified Changes") : localize('specsplice.ai.verifyButton', "Run Tests"), () => this.ai.canApply ? this.ai.apply() : this.ai.verify(), aiReason ?? (!this.code.available ? structuralReason : undefined)),
			status: this.ai.status
		} : undefined;
		const updateReason = aiReason ?? (!this.project.projectRoot ? localize('specsplice.codeUpdate.saveFirst', "Open or Save a Project Before Updating Its Codebase.") : undefined);
		const assisted = generation && typeof this.ai.inspectCodeGeneration === 'function' ? generation : undefined;
		const run = assisted && this.ai.codeGeneration;
		const setupReason = updateReason ?? (!this.project.model.semantics.elements.some(element => element.kind === 'feature') ? localize('specsplice.featureCode.featureRequired', "Add a feature with a diagram before preparing code.") : undefined);
		const update = this.code.context || !assisted ? action(localize('specsplice.codeUpdate.button', "Update Codebase from Diagrams"), () => this.ai.updateCodebase(), updateReason) : undefined;
		let reviewed = assisted && action(localize('specsplice.featureCode.start', "Prepare Code from Diagrams"), () => assisted.ui.configure(), setupReason);
		if (assisted && run) {
			if (hasFeatureCodeReview(run)) { reviewed = action(localize('specsplice.featureCode.openReview', "Review AI Code Changes"), async () => assisted.review(), aiReason); }
			else if (run.status === 'waitingUser') { reviewed = action(localize('specsplice.featureCode.clarify', "Answer Clarifications"), () => assisted.ui.clarify(), aiReason); }
			else { reviewed = action(localize('specsplice.featureCode.resume', "Resume Generation"), () => this.ai.resumeCodeGeneration(), aiReason); }
		}
		renderSpecspliceCodeActions(parent, this.controls, {
			update,
			reviewedGeneration: assisted && {
				action: run?.status === 'generating' && busy ? undefined : reviewed,
				prepareNew: run && ['ready', 'verified', 'failed', 'applied', 'undone'].includes(run.status) ? action(localize('specsplice.featureCode.startNew', "Prepare New Code Changes"), () => assisted.ui.configure(), setupReason) : undefined,
				renderStatus: container => assisted.ui.renderProgress(container, run, this.controls, busy)
			},
			prepare: action(localize('specsplice.review.prepare', "Prepare Model to Code Review"), () => this.ai.implement(), structuralReason ?? (!executable ? localize('specsplice.code.behaviorRequired', "Complete the executable behavior and runtime in Project Settings to prepare a local code review.") : undefined)),
			continuity: action(localize('specsplice.continuity.toggle', "Start or Stop Continuous Preparation"), () => this.ai.configureContinuity(), structuralReason),
			continuityStatus: this.ai.continuityStatus,
			worktree,
			review: this.ai.structuralReview ? { label: localize('specsplice.ai.reviewButton', "Review Changes"), run: () => this.host.showReview() } : undefined,
			sources: this.code.context ? [
				action(localize('specsplice.code.inspectButton', "Code Evidence"), () => this.code.inspect(), this.code.busy ? localize('specsplice.operationWait', "Wait for the Active Specsplice Operation to Finish.") : undefined),
				action(localize('specsplice.shortcuts.update', "Update Diagrams from Codebase"), () => this.commandService.executeCommand('specsplice.ai.updateDiagrams'), aiReason)
			] : undefined,
			recovery, settings, reviewActions
		});
		this.renderWorkflow(parent, 'history');
	}

	renderProjectActions(parent: HTMLElement): void {
		parent.classList.add('specsplice-action-menu');
		dom.append(parent, dom.$('h1')).textContent = localize('specsplice.project.settingsTitle', "Project Settings");
		const menu = new SpecspliceActionMenu(this.controls);
		const commands = (container: HTMLElement, entries: readonly (readonly [string, string, ThemeIcon, string?, ('action' | 'navigation')?])[]) => {
			for (const [label, command, icon, description, kind] of entries) { menu.action(container, label, () => this.commandService.executeCommand(command), { icon, description, kind }); }
		};
		const files = menu.disclosure(parent, localize('specsplice.project.files', "Open and Save"), 'project-files', { icon: Codicon.folderOpened, openByDefault: true });
		commands(files, [
			[localize('specsplice.saveCopy', "Save Project Copy"), 'specsplice.saveCopy', Codicon.saveAs, localize('specsplice.project.copyHelp', "Save a separate copy of this project.")],
			[localize('specsplice.reload', "Reload Project"), 'specsplice.reload', Codicon.refresh, localize('specsplice.project.reloadHelp', "Read the saved project again; review unsaved changes first.")],
			[localize('specsplice.importCode', "Import Codebase"), 'specsplice.importCodebase', Codicon.fileCode, localize('specsplice.project.importHelp', "Start a source inventory from an existing codebase.")]
		]);
		const modelFiles = menu.disclosure(files, localize('specsplice.project.modelFiles', "Advanced · Model Files"), 'project-model-files', { icon: Codicon.json });
		commands(modelFiles, [[localize('specsplice.openModel', "Open Model"), 'specsplice.openModel', Codicon.goToFile, undefined, 'navigation']]);
		if (this.project.error || this.project.loading) { return; }
		const model = menu.disclosure(parent, localize('specsplice.project.design', "Model and Architecture"), 'project-architecture', { icon: Codicon.symbolStructure, openByDefault: true });
		const explore = menu.section(model, localize('specsplice.project.explore', "Explore"), { compact: true });
		commands(explore, [[localize('specsplice.systemMap', "System Map"), 'specsplice.showSystemMap', Codicon.typeHierarchy, localize('specsplice.project.mapHelp', "Explore boundaries, elements and relationships."), 'navigation']]);
		if ((this.project.model.version === 4 || this.project.model.version === 5) && this.project.editable) {
			const define = menu.section(model, localize('specsplice.project.define', "Edit Specification"), { compact: true });
			commands(define, [
				[localize('specsplice.blueprint.edit', "Edit Blueprint"), 'specsplice.blueprint', Codicon.edit, localize('specsplice.project.blueprintHelp', "Define structure, ownership and shared contracts.")],
				[localize('specsplice.task.edit', "Tasks and Clarifications"), 'specsplice.taskIntent', Codicon.tasklist],
				[localize('specsplice.task.profile', "Choose Runtime and Review Stack Plan"), 'specsplice.selectStructuralProfile', Codicon.server]
			]);
			const behavior = menu.disclosure(parent, localize('specsplice.project.behavior', "Executable Behavior"), 'project-behavior', { icon: Codicon.symbolMethod });
			const edit = menu.section(behavior, localize('specsplice.behavior.edit', "Edit Behavior"), { compact: true });
			commands(edit, [
				[localize('specsplice.states.edit', "Edit Executable State Machine"), 'specsplice.stateMachine', Codicon.circleLarge],
				[localize('specsplice.interaction.edit', "Edit Executable Interaction"), 'specsplice.interaction', Codicon.arrowSwap],
				[localize('specsplice.predicate.edit', "Edit Pure Predicate"), 'specsplice.predicate', Codicon.symbolOperator],
				[localize('specsplice.messaging.edit', "Edit Messaging Topology"), 'specsplice.messaging', Codicon.broadcast]
			]);
			const verify = menu.section(behavior, localize('specsplice.behavior.verify', "Cases and Simulation"), { compact: true });
			if (this.project.model.foundation.messaging?.length) { commands(verify, [[localize('specsplice.messaging.simulate', "Simulate Messaging"), 'specsplice.simulateMessaging', Codicon.play]]); }
			if (this.project.model.foundation.stateMachines?.length) { commands(verify, [[localize('specsplice.states.simulate', "Simulate State Machine"), 'specsplice.ai.simulateStates', Codicon.play]]); }
			menu.action(verify, localize('specsplice.pure.expectations', "Independent Business Expectations"), () => this.ai.editPureCriteria(), { icon: Codicon.beaker });
			const technical = menu.disclosure(behavior, localize('specsplice.behavior.technical', "Code and Context"), 'project-behavior-code', { icon: Codicon.code });
			commands(technical, [[localize('specsplice.task.preview', "Structural AI Context Preview"), 'specsplice.prepareStructuralContext', Codicon.eye, undefined, 'navigation']]);
			menu.action(technical, localize('specsplice.pure.reverse', "Reverse Model Behavior from Code"), () => this.ai.structuralReverse(), { icon: Codicon.arrowSwap });
		}
		const developer = menu.disclosure(parent, localize('specsplice.project.developerTools', "Developer Tools"), 'project-developer-tools', { icon: Codicon.tools });
		commands(developer, [
			[localize('specsplice.files', "Files"), 'specsplice.openFiles', Codicon.files, undefined, 'navigation'],
			[localize('specsplice.terminal', "Terminal"), 'specsplice.openTerminal', Codicon.terminal, undefined, 'navigation'],
			[localize('specsplice.debug', "Debug"), 'workbench.view.debug', Codicon.debugAlt, undefined, 'navigation'],
			[localize('specsplice.git', "Git"), 'workbench.view.scm', Codicon.sourceControl, undefined, 'navigation']
		]);
	}

	constructor(
		private readonly host: SpecspliceWorkflowContentHost,
		private readonly controls: SpecspliceControls,
		private readonly project: SpecspliceProjectService,
		private readonly ai: ISpecspliceAiService,
		private readonly configurationService: IConfigurationService,
		private readonly notifications: INotificationService,
		private readonly code: ISpecspliceCodeService,
		private readonly commandService: ICommandService
	) {
	}
}
