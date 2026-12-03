import './media/specsplice.css';
import * as dom from '../../../../base/browser/dom.js';
import { localize } from '../../../../nls.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IHoverService } from '../../../../platform/hover/browser/hover.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IKeybindingService } from '../../../../platform/keybinding/common/keybinding.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { IViewPaneOptions, ViewPane } from '../../../browser/parts/views/viewPane.js';
import { IViewDescriptorService } from '../../../common/views.js';
import { viewLabels } from './specspliceLabels.js';
import { getDiagramGroups, getFeatureViews } from '../common/visualNavigation.js';
import { isSourceEvidenceModel } from '../common/modelFoundation.js';
import { ModelView } from '../common/modelTypes.js';
import { SpecspliceControls } from './specspliceControls.js';
import { specspliceErrorNotification, describeSpecspliceError } from './specspliceErrors.js';
import { renderSpecspliceErrorNotice } from './specspliceErrorNotice.js';
import { SpecspliceProjectService, ISpecspliceProjectService } from './specspliceProjectService.js';
import { specspliceFocusedSurface, getSpecspliceAccessibilityHint } from './specspliceAccessibilityContext.js';
import { AccessibilityVerbositySettingId } from '../../accessibility/browser/accessibilityConfiguration.js';
import { ISpecspliceAiService } from './specspliceAiService.js';
import { ISpecspliceCodeService } from './specspliceCodeService.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { renderIcon } from '../../../../base/browser/ui/iconLabel/iconLabels.js';
import { type ThemeIcon } from '../../../../base/common/themables.js';
import { diagramIcon, prependSpecspliceIcon } from './specspliceIcons.js';
import { SpecspliceActionMenu } from './specspliceActionMenu.js';

export const SPECSPLICE_VIEW_CONTAINER_ID = 'workbench.view.ordito';
export const SPECSPLICE_VIEW_ID = 'ordito.systemFeatures';

/** Native sidebar, deliberately separate from the physical file explorer. */
export class SpecspliceView extends ViewPane {
	private navigationBody: HTMLElement | undefined;
	private readonly controls = this._register(new SpecspliceControls(error => this.notifications.error(specspliceErrorNotification(error, 'edit', this.project.model))));
	private readonly groupListeners = this._register(new DisposableStore());
	private readonly collapsed = new Map<string, Set<string>>();
	private readonly groups = new Map<string, HTMLDetailsElement>();
	private groupContext = '';
	private readonly diagramButtons = new Map<string, HTMLButtonElement[]>();
	private currentDiagramId?: string;
	private mapButton?: HTMLButtonElement;
	private renderedState = '';

	constructor(
		options: IViewPaneOptions,
		@IKeybindingService keybindingService: IKeybindingService,
		@IContextMenuService contextMenuService: IContextMenuService,
		@IConfigurationService configurationService: IConfigurationService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IViewDescriptorService viewDescriptorService: IViewDescriptorService,
		@IInstantiationService instantiationService: IInstantiationService,
		@IOpenerService openerService: IOpenerService,
		@IThemeService themeService: IThemeService,
		@IHoverService hoverService: IHoverService,
		@IStorageService storageService: IStorageService,
		@ISpecspliceProjectService private readonly project: SpecspliceProjectService,
		@ICommandService private readonly commandService: ICommandService,
		@ISpecspliceAiService private readonly ai: ISpecspliceAiService,
		@ISpecspliceCodeService private readonly code: ISpecspliceCodeService,
		@INotificationService private readonly notifications: INotificationService,
	) {
		super(options, keybindingService, contextMenuService, configurationService, contextKeyService, viewDescriptorService, instantiationService, openerService, themeService, hoverService);
		const saved = storageService.getObject<Record<string, string[]>>('ordito.sidebar.collapsedGroups', StorageScope.WORKSPACE, {});
		if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
			for (const [context, ids] of Object.entries(saved)) {
				if (Array.isArray(ids)) { this.collapsed.set(context, new Set(ids.filter(id => typeof id === 'string'))); }
			}
		}
		this._register(storageService.onWillSaveState(() => {
			this.captureGroups();
			storageService.store('ordito.sidebar.collapsedGroups', JSON.stringify(Object.fromEntries([...this.collapsed].map(([context, ids]) => [context, [...ids]]))), StorageScope.WORKSPACE, StorageTarget.MACHINE);
		}));
		this._register(project.onDidChange(() => this.renderNavigation()));
		this._register(ai.onDidChange(() => this.renderNavigation()));
		this._register(code.onDidChange(() => this.renderNavigation()));
		this._register(configurationService.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration(AccessibilityVerbositySettingId.Specsplice) || event.affectsConfiguration('chat.disableAIFeatures')) { this.renderNavigation(true); }
		}));
		this._register(keybindingService.onDidUpdateKeybindings(() => this.renderNavigation(true)));
	}

	protected override renderBody(container: HTMLElement): void {
		super.renderBody(container);
		this.navigationBody = dom.append(container, dom.$('nav.specsplice-sidebar'));
		this.navigationBody.tabIndex = -1;
		specspliceFocusedSurface.bindTo(this._register(this.scopedContextKeyService.createScoped(this.navigationBody))).set('navigation');
		this.navigationBody.setAttribute('aria-label', localize('specsplice.systemFeatures', "System and Features"));
		void this.project.restore();
		this.renderNavigation(true);
	}

	protected override layoutBody(height: number, width: number): void {
		super.layoutBody(height, width);
		if (this.navigationBody) { dom.size(this.navigationBody, width, height); }
	}

	override focus(): void {
		super.focus();
		this.controls.focusFirst();
	}

	captureAccessibilityFocus(): () => void {
		return this.navigationBody ? this.controls.captureFocus(this.navigationBody) : () => this.focus();
	}

	private captureGroups(): void {
		const collapsed = this.collapsed.get(this.groupContext);
		if (collapsed) {
			for (const [id, details] of this.groups) {
				if (details.open) { collapsed.delete(id); } else { collapsed.add(id); }
			}
		}
	}

	private group(parent: HTMLElement, id: string, title: string, icon: ThemeIcon = Codicon.folder, count?: number): HTMLElement {
		const collapsed = this.collapsed.get(this.groupContext)!;
		const details = dom.append(parent, dom.$<HTMLDetailsElement>('details.specsplice-navigation-group'));
		details.open = !collapsed.has(id);
		const summary = dom.append(details, dom.$('summary'));
		details.dataset.level = id === 'system' ? 'system' : id.startsWith('feature:') ? 'feature' : 'category';
		const chevron = renderIcon(Codicon.chevronRight); chevron.classList.add('specsplice-nav-chevron'); chevron.setAttribute('aria-hidden', 'true'); summary.append(chevron);
		const glyph = renderIcon(icon); glyph.setAttribute('aria-hidden', 'true'); summary.append(glyph);
		dom.append(summary, dom.$('span.specsplice-nav-label')).textContent = title;
		if (count !== undefined) { const badge = dom.append(summary, dom.$('span.specsplice-nav-count')); badge.textContent = String(count); badge.setAttribute('aria-hidden', 'true'); summary.setAttribute('aria-label', localize('specsplice.navigation.diagramCount', "{0}, {1} diagrams", title, count)); }
		this.controls.trackFocus(id, summary);
		this.groups.set(id, details);
		this.groupListeners.add(dom.addDisposableListener(details, 'toggle', () => {
			if (details.open) { collapsed.delete(id); } else { collapsed.add(id); }
		}));
		return dom.append(details, dom.$('.specsplice-navigation-group-content'));
	}

	private diagramButton(parent: HTMLElement, view: ModelView, id = `view:${view.id}`): void {
		const button = this.controls.button(parent, view.name, () => this.commandService.executeCommand('specsplice.showDiagram', view.id), id);
		const buttons = this.diagramButtons.get(view.id);
		if (buttons) { buttons.push(button); } else { this.diagramButtons.set(view.id, [button]); }
		button.setAttribute('aria-current', String(view.id === this.currentDiagramId));
		button.classList.add('specsplice-diagram-entry');
		prependSpecspliceIcon(button, diagramIcon(view.kind));
	}


	private renderNavigation(force = false): void {
		const body = this.navigationBody;
		if (!body) { return; }
		const model = this.project.model;
		const state = JSON.stringify([this.project.modelUri?.toString(), model.id, this.project.modelRevision, this.project.loading, this.project.error, this.project.editable, this.project.hasDiagramErrors, this.ai.busy, this.code.busy]);
		const current = this.project.section === 'diagram' ? this.project.activeView?.id : undefined;
		if (!force && this.renderedState === state) {
			if (current !== this.currentDiagramId) {
				for (const button of this.diagramButtons.get(this.currentDiagramId ?? '') ?? []) { button.setAttribute('aria-current', 'false'); }
				for (const button of this.diagramButtons.get(current ?? '') ?? []) { button.setAttribute('aria-current', 'true'); }
				this.currentDiagramId = current;
			}
			const mapCurrent = String(this.project.section === 'map');
			if (this.mapButton && this.mapButton.getAttribute('aria-current') !== mapCurrent) { this.mapButton.setAttribute('aria-current', mapCurrent); }
			return;
		}
		this.renderedState = state;
		this.currentDiagramId = current;
		this.diagramButtons.clear();
		this.captureGroups();
		this.groups.clear();
		this.groupListeners.clear();
		this.groupContext = JSON.stringify([this.project.modelUri?.toString() ?? 'demo', model.id]);
		if (!this.collapsed.has(this.groupContext)) { this.collapsed.set(this.groupContext, new Set()); }
		body.setAttribute('aria-description', getSpecspliceAccessibilityHint(this.configurationService, this.keybindingService));
		this.controls.render(body, () => {
			dom.clearNode(body);
			const actionMenu = new SpecspliceActionMenu(this.controls);
			const toolbar = dom.append(body, dom.$('div.specsplice-outline-tools.specsplice-sidebar-navigation'));
			prependSpecspliceIcon(this.controls.button(toolbar, localize('specsplice.home', "Home"), () => this.commandService.executeCommand('specsplice.showHome').catch(error => this.notifications.error(specspliceErrorNotification(error, 'edit', this.project.model)))), Codicon.home);
			const map = this.controls.button(toolbar, localize('specsplice.systemMap', "System Map"), () => this.commandService.executeCommand('specsplice.showSystemMap').catch(error => this.notifications.error(specspliceErrorNotification(error, 'edit', this.project.model))));
			this.mapButton = map;
			map.disabled = this.project.loading || !!this.project.error; map.setAttribute('aria-current', String(this.project.section === 'map')); prependSpecspliceIcon(map, Codicon.typeHierarchy);
			const search = this.controls.button(toolbar, localize('specsplice.search.button', "Search System"), () => this.commandService.executeCommand('specsplice.search').catch(error => this.notifications.error(specspliceErrorNotification(error, 'edit', this.project.model))));
			search.disabled = this.project.loading || !!this.project.error; prependSpecspliceIcon(search, Codicon.search);
			if (this.project.editable && !isSourceEvidenceModel(model)) {
				const create = this.controls.details(toolbar, localize('specsplice.outline.new', "New"), 'outline-new');
				create.classList.add('specsplice-action-menu');
				const authored = actionMenu.section(create, localize('specsplice.outline.create', "Create"), { compact: true });
				const architecture = actionMenu.section(create, localize('specsplice.outline.define', "Define Architecture"), { compact: true });
				for (const [label, command, icon, description] of [
					[localize('specsplice.addFeature', "Add Feature"), 'specsplice.addFeature', Codicon.symbolEvent, localize('specsplice.outline.featureHelp', "Group related diagrams and capabilities.")],
					[localize('specsplice.addDiagram', "Add Diagram"), 'specsplice.addDiagram', Codicon.newFile, localize('specsplice.outline.diagramHelp', "Create a view of your system.")],
					[localize('specsplice.blueprint.sidebar', "Structural Blueprint"), 'specsplice.blueprint', Codicon.symbolStructure, localize('specsplice.outline.blueprintHelp', "Define structure, ownership and shared contracts.")]
				] as const) {
					const button = actionMenu.action(command === 'specsplice.blueprint' ? architecture : authored, label, () => { this.controls.setExpanded('outline-new', false); return this.commandService.executeCommand(command); }, { icon, description });
					button.disabled = this.ai.busy || this.code.busy || (command === 'specsplice.blueprint' ? model.version !== 4 && model.version !== 5 : this.project.hasDiagramErrors);
					if (command === 'specsplice.blueprint') { button.classList.add('specsplice-sidebar-blueprint'); }
				}
			}
			if (this.project.loading || this.project.error) {
				if (this.project.error) { renderSpecspliceErrorNotice(body, describeSpecspliceError(this.project.errorCause ?? this.project.error, 'load', model), this.controls); }
				else { dom.append(body, dom.$('p.specsplice-status', { role: 'status' })).textContent = localize('specsplice.loading', "Loading model…"); }
				this.controls.button(body, localize('specsplice.openModel', "Open Model"), () => this.commandService.executeCommand('specsplice.openModel'));
				return;
			}
			const project = this.group(body, 'system', model.name, Codicon.server);
			if (this.project.hasDiagramErrors) {
				dom.append(body, dom.$('p')).textContent = localize('specsplice.draft.navigation', "Correct the Draft Specification to Restore Diagram Navigation. Saving and Undo Remain Available.");
				this.controls.button(body, localize('specsplice.openModelSource', "Edit Model Specification"), () => this.commandService.executeCommand('specsplice.openModelSource'));
				return;
			}
			if (isSourceEvidenceModel(model)) {
				dom.append(project, dom.$('p')).textContent = localize('specsplice.import.pendingSidebar', "Source inventory ready. Generate the project diagrams, then review and apply all changes together.");
				return;
			}
			for (const group of getDiagramGroups(model)) {
				if (!group.featureId && !group.views.length && model.views.length) { continue; }
				const section = dom.append(project, dom.$('section.specsplice-diagram-group'));
				section.setAttribute('aria-label', group.name);
				const feature = model.semantics.elements.find(element => element.id === group.featureId);
				const related = feature ? getFeatureViews(model, feature).filter(view => !group.views.some(owned => owned.id === view.id)) : [];
				const context = group.featureId ? this.group(section, `feature:${group.featureId}`, group.name, Codicon.symbolEvent, group.views.length + related.length) : section;
				if (this.project.editable && group.featureId) {
					const actions = this.controls.details(context, localize('specsplice.featureOptions', "Feature Options"), `feature-options:${group.featureId}`);
					actions.parentElement?.classList.add('specsplice-feature-options');
					actionMenu.header(actions, group.name, localize('specsplice.feature', "Feature"), Codicon.symbolEvent);
					const manage = actionMenu.section(actions, localize('specsplice.feature.manage', "Manage Feature"), { compact: true });
					for (const [label, command, icon] of [
						[localize('specsplice.addDiagram', "Add Diagram"), 'specsplice.addDiagram', Codicon.newFile],
						[localize('specsplice.renameFeature', "Rename Feature"), 'specsplice.renameFeature', Codicon.edit]
					] as const) {
						actionMenu.action(manage, label, () => this.commandService.executeCommand(command, group.featureId), { id: `${command}:${group.featureId}`, icon });
					}
					const remove = actionMenu.section(actions, localize('specsplice.menu.remove', "Remove"), { compact: true, tone: 'danger' });
					actionMenu.action(remove, localize('specsplice.deleteFeature', "Delete Feature"), () => this.commandService.executeCommand('specsplice.deleteFeature', group.featureId), { id: `specsplice.deleteFeature:${group.featureId}`, icon: Codicon.trash, kind: 'destructive', description: localize('specsplice.feature.deleteHelp', "Review the affected elements before deleting.") });
				}
				if (!group.views.length && !related.length) {
					dom.append(context, dom.$('p')).textContent = localize('specsplice.noGroupDiagrams', "No diagrams in this context.");
				}
				for (const [kind, views] of Map.groupBy(group.views, view => view.kind)) {
					const category = this.group(context, `${group.featureId ?? 'system'}:${kind}`, viewLabels[kind], diagramIcon(kind), views.length);
					category.parentElement!.dataset.kind = kind;
					for (const view of views) {
						this.diagramButton(category, view);
					}
				}
				if (related.length) {
					dom.append(context, dom.$('p')).textContent = localize('specsplice.relatedDiagrams', "Related Diagrams");
					for (const view of related) { this.diagramButton(context, view, `related:${JSON.stringify([group.featureId, view.id])}`); }
				}
			}
		});
	}
}
