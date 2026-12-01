import * as dom from '../../../../base/browser/dom.js';
import { AccessibleContentProvider, AccessibleViewProviderId, AccessibleViewType, IAccessibleViewService } from '../../../../platform/accessibility/browser/accessibleView.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { localize2 } from '../../../../nls.js';
import { IDisposable } from '../../../../base/common/lifecycle.js';
import { IAccessibleViewImplementation } from '../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { ContextKeyExpr, IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { IViewsService } from '../../../services/views/common/viewsService.js';
import { AccessibilityVerbositySettingId } from '../../accessibility/browser/accessibilityConfiguration.js';
import { AccessibilityHelpAction, AccessibleViewAction } from '../../accessibility/browser/accessibleViewActions.js';
import { specspliceFocusedSurface } from './specspliceAccessibilityContext.js';
import { describeSpecspliceDiagram, describeSpecspliceHelp } from './specspliceAccessibleContent.js';
import { SpecspliceEditor } from './specspliceEditor.js';
import { ISpecspliceProjectService } from './specspliceProjectService.js';
import { SPECSPLICE_VIEW_ID, SpecspliceView } from './specspliceView.js';

/** Both native entry points share current project state and stay scoped to Specsplice focus. */
abstract class SpecspliceAccessibleImplementation implements IAccessibleViewImplementation {
	readonly priority = 110;
	readonly when = ContextKeyExpr.or(specspliceFocusedSurface.isEqualTo('editor'), specspliceFocusedSurface.isEqualTo('navigation'));
	abstract readonly name: string;
	abstract readonly type: AccessibleViewType;

	getProvider(accessor: ServicesAccessor): AccessibleContentProvider | undefined {
		const project = accessor.get(ISpecspliceProjectService);
		const editorService = accessor.get(IEditorService);
		const viewsService = accessor.get(IViewsService);
		const surface = accessor.get(IContextKeyService).getContext(dom.getActiveElement()).getValue<string>(specspliceFocusedSurface.key);
		if (surface !== 'editor' && surface !== 'navigation') { return undefined; }
		const editor = editorService.activeEditorPane;
		const navigation = viewsService.getActiveViewWithId<SpecspliceView>(SPECSPLICE_VIEW_ID);
		const origin = surface === 'navigation' ? navigation : editor instanceof SpecspliceEditor ? editor : undefined;
		if (!origin) { return undefined; }
		const restoreFocus = origin.captureAccessibilityFocus();
		const resource = project.modelUri?.toString();
		const content = () => this.type === AccessibleViewType.Help ? describeSpecspliceHelp(project) : origin instanceof SpecspliceEditor ? origin.describeCurrentContext() : describeSpecspliceDiagram(project);
		return new AccessibleContentProvider(AccessibleViewProviderId.Specsplice,
			{ type: this.type, language: 'plaintext', customHelp: () => describeSpecspliceHelp(project) }, content,
			() => {
				if (surface === 'editor' && editorService.activeEditorPane !== origin) { return; }
				if (surface === 'navigation' && viewsService.getActiveViewWithId<SpecspliceView>(SPECSPLICE_VIEW_ID) !== origin) { return; }
				if (resource === project.modelUri?.toString()) { restoreFocus(); } else { origin.focus(); }
			}, AccessibilityVerbositySettingId.Specsplice, undefined, undefined, undefined, undefined, origin instanceof SpecspliceEditor ? origin.onDidChangeReading : project.onDidChange);
	}
}

export class SpecspliceAccessibleView extends SpecspliceAccessibleImplementation {
	readonly name = 'specsplice-diagram';
	readonly type = AccessibleViewType.View;
}

export class SpecspliceAccessibilityHelp extends SpecspliceAccessibleImplementation {
	readonly name = 'specsplice-help';
	readonly type = AccessibleViewType.Help;
}

/** Cover native keybindings before the registry dispatcher reaches the Eventually phase. */
export function registerSpecspliceAccessibleStartup(implementation: IAccessibleViewImplementation): IDisposable {
	const command = implementation.type === AccessibleViewType.View ? AccessibleViewAction : AccessibilityHelpAction;
	return command.addImplementation(implementation.priority - 1, `${implementation.name}-startup`, accessor => {
		const provider = implementation.getProvider(accessor);
		if (!provider) { return false; }
		try { accessor.get(IAccessibleViewService).show(provider); return true; }
		catch { provider.dispose(); return false; }
	}, implementation.when);
}

// Native registry dispatch is installed in the Eventually phase. Specsplice's explicit reading
// control must also work immediately after startup, using the same provider and service.
registerAction2(class extends Action2 {
	constructor() {
		super({ id: 'specsplice.readContext', title: localize2('specsplice.readContext', "Specsplice: Read Current Context"), f1: true,
			precondition: ContextKeyExpr.or(specspliceFocusedSurface.isEqualTo('editor'), specspliceFocusedSurface.isEqualTo('navigation')) });
	}
	run(accessor: ServicesAccessor): void {
		const provider = new SpecspliceAccessibleView().getProvider(accessor);
		if (provider) {
			try { accessor.get(IAccessibleViewService).show(provider); }
			catch (error) { provider.dispose(); throw error; }
		}
	}
});
