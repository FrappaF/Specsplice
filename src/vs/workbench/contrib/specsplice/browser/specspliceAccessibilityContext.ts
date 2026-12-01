import { localize } from '../../../../nls.js';
import { RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IKeybindingService } from '../../../../platform/keybinding/common/keybinding.js';
import { AccessibilityVerbositySettingId } from '../../accessibility/browser/accessibilityConfiguration.js';

export const specspliceFocusedSurface = new RawContextKey<string>('specspliceFocusedSurface', '', localize('specsplice.focusedSurface', "The focused Specsplice workbench surface."));

/** Resolve actual user keybindings and honor the feature's verbosity setting. */
export function getSpecspliceAccessibilityHint(configuration: IConfigurationService, keybindings: IKeybindingService): string {
	if (!configuration.getValue<boolean>(AccessibilityVerbositySettingId.Specsplice)) { return ''; }
	const help = keybindings.lookupKeybinding('editor.action.accessibilityHelp')?.getAriaLabel();
	const view = keybindings.lookupKeybinding('editor.action.accessibleView')?.getAriaLabel();
	return help && view
		? localize('specsplice.accessibilityHint', "Use {0} for Accessibility Help or {1} to read the diagram as text.", help, view)
		: localize('specsplice.accessibilityHintUnassigned', "Use Open Accessibility Help or Open Accessible View from the Command Palette.");
}
