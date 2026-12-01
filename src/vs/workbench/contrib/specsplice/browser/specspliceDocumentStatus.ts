import { localize } from '../../../../nls.js';

interface DocumentStatus {
	error?: string; saveError?: string; loading: boolean; dirty: boolean; hasDocument: boolean; draft: boolean;
	operation?: string; codeChanged: boolean; readOnly?: boolean;
}

/** File persistence never stands in for validation, verification or successful application. */
export function specspliceDocumentStatus(state: DocumentStatus): string {
	if (state.error) { return localize('specsplice.status.unavailable', "Project Could Not Be Opened"); }
	if (state.saveError) { return localize('specsplice.status.saveFailed', "Changes Could Not Be Saved"); }
	if (state.loading) { return localize('specsplice.loading', "Loading model…"); }
	if (state.operation) { return state.operation; }
	if (state.dirty) { return localize('specsplice.unsaved', "Unsaved Model Changes"); }
	if (state.draft) { return localize('specsplice.status.draft', "Draft Saved · Corrections Required"); }
	if (state.readOnly) { return localize('specsplice.status.readOnly', "Read-Only Model"); }
	if (state.codeChanged) { return localize('specsplice.codeNeedsDiagrams', "Code Changed · Review Diagram Evidence"); }
	if (state.hasDocument) { return localize('specsplice.status.saved', "Model Saved Locally"); }
	return localize('specsplice.status.ready', "Choose a Project to Begin");
}
