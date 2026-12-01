import * as dom from '../../../../base/browser/dom.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import { SpecspliceControls } from './specspliceControls.js';
import { type SpecspliceErrorInfo } from './specspliceErrors.js';

/** A non-modal explanation shared by forms, project failures and recoverable operations. */
export function renderSpecspliceErrorNotice(parent: HTMLElement, error: SpecspliceErrorInfo, controls: SpecspliceControls): HTMLElement {
	const notice = dom.append(parent, dom.$('section.specsplice-error-notice', { role: 'alert' }));
	const title = dom.append(notice, dom.$('h3', { id: generateUuid() }));
	title.textContent = error.title;
	notice.setAttribute('aria-labelledby', title.id);
	const explanation = dom.append(notice, dom.$('dl'));
	for (const [label, value] of [
		[localize('specsplice.error.causeLabel', "Cause"), error.cause],
		[localize('specsplice.error.resolutionLabel', "How to Resolve"), error.resolution]
	]) {
		dom.append(explanation, dom.$('dt')).textContent = label;
		dom.append(explanation, dom.$('dd')).textContent = value;
	}
	if (error.details) {
		const details = controls.details(notice, localize('specsplice.properties.technical', "Technical Details"), `error-details:${error.title}:${error.details}`);
		dom.append(details, dom.$('pre')).textContent = error.details;
	}
	return notice;
}
