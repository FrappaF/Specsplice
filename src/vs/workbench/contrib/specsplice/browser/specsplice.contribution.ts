import { localize, localize2 } from '../../../../nls.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { IInstantiationService, ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ConfigurationScope, Extensions as ConfigurationExtensions, IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { KeyCode, KeyMod } from '../../../../base/common/keyCodes.js';
import { KeybindingWeight } from '../../../../platform/keybinding/common/keybindingsRegistry.js';
import { CommandsRegistry } from '../../../../platform/commands/common/commands.js';
import { EditorPaneDescriptor, IEditorPaneRegistry } from '../../../browser/editor.js';
import { EditorExtensions, IEditorFactoryRegistry, IEditorSerializer } from '../../../common/editor.js';
import { EditorInput } from '../../../common/editor/editorInput.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { IEditorResolverService, RegisteredEditorPriority } from '../../../services/editor/common/editorResolverService.js';
import { registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { SpecspliceInput } from './specspliceInput.js';
import { SpecspliceStartup } from './specspliceStartup.js';
import { SpecspliceEditor } from './specspliceEditor.js';
import { SpecspliceProjectService, ISpecspliceProjectService } from './specspliceProjectService.js';
import { SPECSPLICE_VIEW_CONTAINER_ID, SPECSPLICE_VIEW_ID, SpecspliceView } from './specspliceView.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { ViewPaneContainer } from '../../../browser/parts/views/viewPaneContainer.js';
import { Extensions as ViewExtensions, IViewContainersRegistry, IViewsRegistry, ViewContainerLocation } from '../../../common/views.js';
import { IViewsService } from '../../../services/views/common/viewsService.js';
import { UndoCommand, RedoCommand } from '../../../../editor/browser/editorExtensions.js';
import './specspliceEditing.js';
import './specspliceNavigation.js';
import { SpecspliceAccessibilityHelp, SpecspliceAccessibleView, registerSpecspliceAccessibleStartup } from './specspliceAccessibility.js';
import { AccessibleViewRegistry } from '../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { IWorkingCopyEditorService } from '../../../services/workingCopy/common/workingCopyEditorService.js';
import { IWorkingCopyIdentifier, NO_TYPE_ID } from '../../../services/workingCopy/common/workingCopy.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { Extensions as ConfigurationMigrationExtensions, IConfigurationMigrationRegistry } from '../../../common/configuration.js';
import { SpecspliceDiagramLayout } from './specspliceDiagramLayout.js';
import { IWorkbenchLayoutService, Parts } from '../../../services/layout/browser/layoutService.js';
import { IConfigurationService, ConfigurationTarget } from '../../../../platform/configuration/common/configuration.js';
import { AgentHostGitHubAutoAuthenticationEnabledSettingId } from '../../../../platform/agentHost/common/agentService.js';
import { defaultDiagramCheckpointTimeoutMinutes, maxDiagramCheckpointTimeoutMinutes } from '../common/codeBridge.js';
import { aiReasoningEffortSetting, cliReasoningEfforts } from '../common/aiReasoningEffort.js';
import { diagramCheckpointReasoningEffortSetting, diagramCheckpointTimeoutSetting, diagramExplorationBudgetSetting } from '../common/diagramExplorationSettings.js';
import { defaultProjectDiagramExplorationBudget, maximumSafeDiagramExplorationBudget, minimumDiagramExplorationBudget } from '../common/diagramExplorationBudget.js';
import { specspliceMetadataNames } from './specspliceProjectFiles.js';

class SpecspliceCompatibility extends Disposable {
	static readonly ID = 'workbench.contrib.specspliceCompatibility';

	constructor(@IStorageService storage: IStorageService) {
		super();
		for (const id of CommandsRegistry.getCommands().keys()) {
			if (id.startsWith('specsplice.')) {
				const name = id.slice('specsplice.'.length);
				this._register(CommandsRegistry.registerCommandAlias(`ordito.${name}`, id));
				this._register(CommandsRegistry.registerCommandAlias(`ade.${name}`, id));
			}
		}
		// Profile and workspace state retain their storage namespace across the rename.
		for (const scope of [StorageScope.PROFILE, StorageScope.WORKSPACE]) {
			for (const target of [StorageTarget.MACHINE, StorageTarget.USER]) {
				for (const key of storage.keys(scope, target)) {
					if (!key.startsWith('ade.')) { continue; }
					const currentKey = `ordito.${key.slice('ade.'.length)}`;
					const value = storage.get(key, scope);
					if (value === undefined) { continue; }
					if (storage.get(currentKey, scope) === undefined) { storage.store(currentKey, value, scope, target); }
					storage.remove(key, scope);
				}
			}
		}
	}
}
registerWorkbenchContribution2(SpecspliceCompatibility.ID, SpecspliceCompatibility, WorkbenchPhase.BlockStartup);

class SpecspliceWorkingCopyEditor extends Disposable {
	static readonly ID = 'workbench.contrib.specspliceWorkingCopyEditor';
	constructor(
		@IWorkingCopyEditorService workingCopies: IWorkingCopyEditorService,
		@ISpecspliceProjectService project: SpecspliceProjectService,
		@IInstantiationService instantiationService: IInstantiationService
	) {
		super();
		const handles = (copy: IWorkingCopyIdentifier) =>
			copy.typeId === NO_TYPE_ID && copy.resource.toString() === project.modelUri?.toString();
		this._register(workingCopies.registerHandler({
			handles,
			isOpen: (copy, editor) => handles(copy) && editor instanceof SpecspliceInput,
			createEditor: () => instantiationService.createInstance(SpecspliceInput)
		}));
	}
}
registerWorkbenchContribution2(SpecspliceWorkingCopyEditor.ID, SpecspliceWorkingCopyEditor, WorkbenchPhase.BlockStartup);

class SpecspliceUndoRedo extends Disposable {
	static readonly ID = 'workbench.contrib.specspliceUndoRedo';
	constructor(
		@IEditorService editorService: IEditorService,
		@ISpecspliceProjectService project: SpecspliceProjectService
	) {
		super();
		this._register(UndoCommand.addImplementation(105, 'specsplice', () => editorService.activeEditor instanceof SpecspliceInput ? project.undo() : false));
		this._register(RedoCommand.addImplementation(105, 'specsplice', () => editorService.activeEditor instanceof SpecspliceInput ? project.redo() : false));
	}
}
registerWorkbenchContribution2(SpecspliceUndoRedo.ID, SpecspliceUndoRedo, WorkbenchPhase.AfterRestored);

class SpecspliceAccessibility extends Disposable {
	static readonly ID = 'workbench.contrib.specspliceAccessibility';
	constructor() {
		super();
		for (const implementation of [new SpecspliceAccessibleView(), new SpecspliceAccessibilityHelp()]) {
			this._register(AccessibleViewRegistry.register(implementation));
			this._register(registerSpecspliceAccessibleStartup(implementation));
		}
	}
}
registerWorkbenchContribution2(SpecspliceAccessibility.ID, SpecspliceAccessibility, WorkbenchPhase.BlockStartup);

const specspliceContainer = Registry.as<IViewContainersRegistry>(ViewExtensions.ViewContainersRegistry).registerViewContainer({
	id: SPECSPLICE_VIEW_CONTAINER_ID,
	title: localize2('specsplice.systemFeatures', "System and Features"),
	icon: Codicon.typeHierarchy,
	ctorDescriptor: new SyncDescriptor(ViewPaneContainer, [SPECSPLICE_VIEW_CONTAINER_ID, { mergeViewWithContainerWhenSingleView: true }]),
	storageId: SPECSPLICE_VIEW_CONTAINER_ID,
	order: -1
}, ViewContainerLocation.Sidebar, { isDefault: true });

Registry.as<IViewsRegistry>(ViewExtensions.ViewsRegistry).registerViews([{
	id: SPECSPLICE_VIEW_ID,
	name: localize2('specsplice.systemFeatures', "System and Features"),
	ctorDescriptor: new SyncDescriptor(SpecspliceView),
	canToggleVisibility: false,
	canMoveView: true
}], specspliceContainer);

Registry.as<IEditorPaneRegistry>(EditorExtensions.EditorPane).registerEditorPane(
	EditorPaneDescriptor.create(SpecspliceEditor, SpecspliceEditor.ID, localize('specsplice.editor', "Specsplice")), [new SyncDescriptor(SpecspliceInput)]
);

class SpecspliceSerializer implements IEditorSerializer {
	canSerialize(): boolean { return true; }
	serialize(editor: EditorInput): string { return JSON.stringify({ name: editor.getName() }); }
	deserialize(instantiationService: IInstantiationService, serialized: string): EditorInput {
		const input = instantiationService.createInstance(SpecspliceInput);
		try {
			const saved = JSON.parse(serialized);
			if (typeof saved?.name === 'string' && saved.name.trim()) { input.restoreName(saved.name); }
		} catch { /* Older sessions did not persist a caption. */ }
		return input;
	}
}
const editorFactory = Registry.as<IEditorFactoryRegistry>(EditorExtensions.EditorFactory);
editorFactory.registerEditorSerializer(SpecspliceInput.ID, SpecspliceSerializer);
editorFactory.registerEditorSerializer('workbench.editor.ade', SpecspliceSerializer);

class SpecspliceResolver extends Disposable {
	static readonly ID = 'workbench.contrib.specspliceResolver';
	constructor(
		@IEditorResolverService resolver: IEditorResolverService,
		@IInstantiationService instantiationService: IInstantiationService
	) {
		super();
		for (const pattern of ['specsplice-home:/**', 'ordito-home:/**', 'ade-home:/**']) {
			this._register(resolver.registerEditor(pattern, {
				id: SpecspliceInput.ID, label: localize('specsplice.label', "Specsplice"), priority: RegisteredEditorPriority.exclusive
			}, { singlePerResource: true }, {
				createEditorInput: () => ({ editor: instantiationService.createInstance(SpecspliceInput), options: { pinned: true } })
			}));
		}
	}
}
registerWorkbenchContribution2(SpecspliceResolver.ID, SpecspliceResolver, WorkbenchPhase.BlockStartup);

registerAction2(class extends Action2 {
	constructor() { super({ id: 'specsplice.showHome', title: localize2('specsplice.showHome', "Specsplice: Open Home"), f1: true }); }
	async run(accessor: ServicesAccessor): Promise<void> {
		accessor.get(ISpecspliceProjectService).showHome();
		const editorService = accessor.get(IEditorService);
		const pane = await editorService.openEditor({ resource: SpecspliceInput.RESOURCE, options: { pinned: true, revealIfOpened: true } });
		if (pane instanceof SpecspliceEditor) { pane.showWorkspace(); }
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({ id: 'specsplice.showDiagram', title: localize2('specsplice.return', "Specsplice: Return to Model"), f1: true,
			keybinding: { primary: KeyMod.CtrlCmd | KeyMod.Alt | KeyCode.KeyD, weight: KeybindingWeight.WorkbenchContrib } });
	}
	async run(accessor: ServicesAccessor, viewId?: string): Promise<void> {
		const project = accessor.get(ISpecspliceProjectService);
		const editorService = accessor.get(IEditorService);
		await project.restore();
		const target = viewId ?? project.activeView?.id;
		if (target) { project.showDiagram(target); }
		const pane = await editorService.openEditor({ resource: SpecspliceInput.RESOURCE, options: { pinned: true, revealIfOpened: true } });
		if (pane instanceof SpecspliceEditor) { pane.showWorkspace(); }
	}
});
registerAction2(class extends Action2 {
	constructor() { super({ id: 'specsplice.showNavigation', title: localize2('specsplice.showNavigation', "Specsplice: Show Diagram Navigation"), f1: true }); }
	async run(accessor: ServicesAccessor): Promise<void> { await accessor.get(IViewsService).openViewContainer(SPECSPLICE_VIEW_CONTAINER_ID, true); }
});
CommandsRegistry.registerCommandAlias('specsplice.returnToDiagram', 'specsplice.showDiagram');

registerAction2(class extends Action2 {
	constructor() { super({ id: 'specsplice.ai.prepareReviewedCode', title: localize2('specsplice.featureCode.command', "Specsplice: Prepare Reviewed Code from Diagrams"), f1: true }); }
	async run(accessor: ServicesAccessor): Promise<void> {
		const project = accessor.get(ISpecspliceProjectService);
		const editorService = accessor.get(IEditorService);
		await project.restore();
		const pane = await editorService.openEditor({ resource: SpecspliceInput.RESOURCE, options: { pinned: true, revealIfOpened: true } });
		if (pane instanceof SpecspliceEditor) { await pane.prepareReviewedCodeFromDiagrams(); }
	}
});

registerAction2(class extends Action2 {
	constructor() { super({ id: 'specsplice.openModel', title: localize2('specsplice.openModel', "Specsplice: Open Model"), f1: true }); }
	async run(accessor: ServicesAccessor): Promise<void> {
		const project = accessor.get(ISpecspliceProjectService);
		const editorService = accessor.get(IEditorService);
		await project.chooseModel();
		await editorService.openEditor({ resource: SpecspliceInput.RESOURCE, options: { pinned: true, revealIfOpened: true } });
	}
});

registerAction2(class extends Action2 {
	constructor() { super({ id: 'specsplice.upgradeModelV4', title: localize2('specsplice.upgradeModelV4', "Specsplice: Upgrade Model to Version 4"), f1: true }); }
	run(accessor: ServicesAccessor): void { accessor.get(ISpecspliceProjectService).upgradeToV4(); }
});
registerAction2(class extends Action2 {
	constructor() { super({ id: 'specsplice.openModelSource', title: localize2('specsplice.openModelSource', "Specsplice: Edit Model Specification"), f1: true }); }
	async run(accessor: ServicesAccessor): Promise<void> {
		const resource = accessor.get(ISpecspliceProjectService).modelUri;
		if (resource) { await accessor.get(IEditorService).openEditor({ resource, options: { override: 'default', pinned: true } }); }
	}
});

// Compatibility command for the semantic shell introduced in M1.
registerAction2(class extends Action2 {
	constructor() { super({ id: 'specsplice.workbench.open', title: localize2('specsplice.openProjectHome', "Specsplice: Open Project Home"), f1: true }); }
	async run(accessor: ServicesAccessor): Promise<void> {
		accessor.get(ISpecspliceProjectService).showHome();
		await accessor.get(IEditorService).openEditor({ resource: SpecspliceInput.RESOURCE, options: { pinned: true, revealIfOpened: true } });
	}
});

Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).registerDefaultConfigurations([
	{ overrides: {
		'workbench.startupEditor': 'specspliceHome',
		'workbench.welcomePage.experimentalOnboarding': false,
		'workbench.secondarySideBar.defaultVisibility': 'hidden',
		[AgentHostGitHubAutoAuthenticationEnabledSettingId]: false,
		'files.readonlyInclude': Object.fromEntries(specspliceMetadataNames.flatMap(name => [
			[`**/${name}/reports/**`, true],
			[`**/${name}/structural/sessions/*/review/**`, true],
			[`**/${name}/collaboration/*/review/**`, true]
		]))
	} }
]);

registerWorkbenchContribution2(SpecspliceStartup.ID, SpecspliceStartup, WorkbenchPhase.AfterRestored);
registerWorkbenchContribution2(SpecspliceDiagramLayout.ID, SpecspliceDiagramLayout, WorkbenchPhase.AfterRestored);

registerAction2(class extends Action2 {
	constructor() { super({ id: 'specsplice.toggleWorkbench', title: localize2('specsplice.toggleWorkbench', "Specsplice: Toggle IDE Tools"), f1: true }); }
	async run(accessor: ServicesAccessor): Promise<void> {
		const configuration = accessor.get(IConfigurationService);
		await configuration.updateValue('specsplice.focusDiagrams', configuration.getValue<boolean>('specsplice.focusDiagrams') === false, ConfigurationTarget.WORKSPACE);
	}
});

registerAction2(class extends Action2 {
	constructor() { super({ id: 'specsplice.toggleNavigation', title: localize2('specsplice.toggleNavigation', "Specsplice: Toggle Diagram Navigation"), f1: true }); }
	async run(accessor: ServicesAccessor): Promise<void> {
		const layout = accessor.get(IWorkbenchLayoutService);
		if (layout.isVisible(Parts.SIDEBAR_PART)) { layout.setPartHidden(true, Parts.SIDEBAR_PART); }
		else { await accessor.get(IViewsService).openView(SPECSPLICE_VIEW_ID, true); }
	}
});


Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).registerConfiguration({
	id: 'specsplice', title: 'Specsplice', type: 'object', properties: {
		'specsplice.focusDiagrams': { type: 'boolean', default: true, description: localize('specsplice.focusDiagrams', "Keep diagram work focused. IDE tools return when you open another editor or choose Show IDE.") },
		'specsplice.codeUpdates.suggestAfterSave': { type: 'boolean', default: true, description: localize('specsplice.codeUpdates.suggestAfterSave', "Show an action to update the codebase after saving diagram changes. Update Codebase from Diagrams remains available in the Code tab and Command Palette.") },
		'specsplice.diagramImport.incremental': { type: 'boolean', default: true, description: localize('specsplice.incremental.setting', "Explore architecture in a persistent Codex conversation with local tools and independent diagram drafts. Disable to use the legacy import pipeline.") },
		[aiReasoningEffortSetting]: {
			type: 'string',
			enum: [...cliReasoningEfforts],
			default: 'inherit',
			scope: ConfigurationScope.APPLICATION,
			description: localize('specsplice.ai.reasoningEffortSetting', "Reasoning effort for coding, reconciliation, and assistant requests sent through the AI CLI. Choose inherit to use the CLI configuration. Native chat has its own model picker.")
		},
		[diagramCheckpointTimeoutSetting]: {
			type: 'integer',
			minimum: 1,
			maximum: maxDiagramCheckpointTimeoutMinutes,
			default: defaultDiagramCheckpointTimeoutMinutes,
			scope: ConfigurationScope.APPLICATION,
			description: localize('specsplice.diagram.attemptMinutesSetting', "Maximum minutes for each attempt at a step in automatic diagram generation. The remaining exploration budget can end the attempt sooner.")
		},
		[diagramCheckpointReasoningEffortSetting]: {
			type: 'string',
			enum: ['auto', ...cliReasoningEfforts],
			default: 'auto',
			scope: ConfigurationScope.APPLICATION,
			description: localize('specsplice.diagram.reasoningEffortSetting', "Reasoning effort for diagram generation, audit, and corrections. Auto uses Medium where supported for Codex checkpoints and the CLI configuration for other diagram workflows. Choose inherit to always use the CLI configuration.")
		},
		[diagramExplorationBudgetSetting]: {
			type: 'object',
			scope: ConfigurationScope.APPLICATION,
			default: { ...defaultProjectDiagramExplorationBudget },
			description: localize('specsplice.diagram.defaultBudgetSetting', "Limits for new diagram explorations. Use Set Default Exploration Budget in Specsplice AI Settings to choose a preset or enter values in KiB and minutes."),
			additionalProperties: false,
			required: ['maxToolCalls', 'maxReadBytes', 'maxDurationMs', 'maxModelTurns'],
			properties: {
				maxToolCalls: { type: 'integer', minimum: minimumDiagramExplorationBudget.maxToolCalls, maximum: maximumSafeDiagramExplorationBudget.maxToolCalls },
				maxReadBytes: { type: 'integer', minimum: minimumDiagramExplorationBudget.maxReadBytes, maximum: maximumSafeDiagramExplorationBudget.maxReadBytes },
				maxDurationMs: { type: 'integer', minimum: minimumDiagramExplorationBudget.maxDurationMs, maximum: maximumSafeDiagramExplorationBudget.maxDurationMs },
				maxModelTurns: { type: 'integer', minimum: minimumDiagramExplorationBudget.maxModelTurns, maximum: maximumSafeDiagramExplorationBudget.maxModelTurns }
			}
		}
	}
});

Registry.as<IConfigurationMigrationRegistry>(ConfigurationMigrationExtensions.ConfigurationMigration).registerConfigurationMigrations([
	'specsplice.focusDiagrams', 'specsplice.codeUpdates.suggestAfterSave', 'specsplice.diagramImport.incremental',
	diagramCheckpointTimeoutSetting, diagramCheckpointReasoningEffortSetting, diagramExplorationBudgetSetting
].flatMap(currentKey => {
	const name = currentKey.slice('specsplice.'.length);
	const previousKey = `ordito.${name}`;
	return [previousKey, `ade.${name}`].map(key => ({
		key,
		includeApplication: true,
		migrateFn: (value, accessor) => accessor(currentKey) === undefined && (key === previousKey || accessor(previousKey) === undefined)
			? [[currentKey, { value }], [key, { value: undefined }]]
			: [[key, { value: undefined }]]
	}));
}));
