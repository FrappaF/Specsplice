import { applyDiagramProposal, type DiagramProposal, type ModelPatch } from '../../src/vs/workbench/contrib/specsplice/common/modelProposals.ts';
import { type ModelView, type SemanticModelV4 } from '../../src/vs/workbench/contrib/specsplice/common/modelTypes.ts';
import { canonicalJson } from '../../src/vs/workbench/contrib/specsplice/common/modelSerialization.ts';
import { getMandatoryC4Coverage } from '../../src/vs/workbench/contrib/specsplice/common/diagramC4Coverage.ts';
import { acceptsNotationElement } from '../../src/vs/workbench/contrib/specsplice/common/modelNotation.ts';
import { contentHash } from '../runtime/sourceChanges.ts';

export interface DiagramFeature { id: string; name: string; description: string; evidenceIds: string[]; dependsOn: string[]; elementId?: string }
export interface DiagramFeatureCatalog { revision: string; features: DiagramFeature[] }
export interface DiagramFeaturePlan { featureId?: string; gaps: string[] }
export interface DiagramPlanItem { id: string; name: string; viewKind: ModelView['kind']; intent: string; rationale: string; parentId?: string; dependsOn: string[]; featureId?: string; requiredC4?: true; requiredC4SubjectId?: string; requiredC4ViewId?: string }
export interface DiagramPlan { revision: string; items: DiagramPlanItem[] }
export interface DiagramProjectTask { id: string; status: string; proposalId?: string; gaps: string[] }

/** The catalog's order is deterministic and puts each dependency before its consumers. */
export function diagramFeatureCatalog(features: DiagramFeature[]): DiagramFeatureCatalog {
	const byId = new Map(features.map(feature => [feature.id, feature]));
	const names = new Set(features.map(feature => feature.name.trim().toLowerCase()));
	const elements = features.flatMap(feature => feature.elementId ? [feature.elementId] : []);
	if (features.length > 40 || byId.size !== features.length || names.size !== features.length || new Set(elements).size !== elements.length || features.some(feature => !feature.name.trim() || !feature.description.trim() || !feature.evidenceIds.length)) { throw new Error('invalidFeatureCatalog'); }
	const ordered: DiagramFeature[] = [], visiting = new Set<string>(), visited = new Set<string>();
	const visit = (id: string) => {
		if (visited.has(id)) { return; }
		const feature = byId.get(id);
		if (!feature) { throw new Error('unknownFeatureDependency:' + id); }
		if (visiting.has(id)) { throw new Error('featureCatalogCycle:' + id); }
		visiting.add(id);
		for (const dependency of feature.dependsOn) { visit(dependency); }
		visiting.delete(id);
		visited.add(id);
		ordered.push(feature);
	};
	for (const feature of features) { visit(feature.id); }
	return { revision: contentHash(canonicalJson(ordered)), features: structuredClone(ordered) };
}

/** Each feature finishes its plan and diagrams before the next feature is opened. */
export function diagramFeatureStage(catalog: DiagramFeatureCatalog | undefined, featurePlans: DiagramFeaturePlan[], plan: DiagramPlan | undefined, tasks: DiagramProjectTask[]): { phase: 'discovery' | 'planning' | 'diagrams' | 'review'; nextFeatureId?: string; nextTaskId?: string } {
	if (!catalog) { return { phase: 'discovery' }; }
	for (const featureId of [undefined, ...catalog.features.map(feature => feature.id)]) {
		const feature = featureId ? { nextFeatureId: featureId } : {};
		if (!featurePlans.some(item => item.featureId === featureId)) { return { phase: 'planning', ...feature }; }
		const next = plan?.items.find(item => !item.requiredC4 && item.featureId === featureId && !tasks.some(task => task.id === item.id && ['ready', 'applied', 'cancelled'].includes(task.status)));
		if (next) { return { phase: 'diagrams', ...feature, nextTaskId: next.id }; }
	}
	const required = plan?.items.find(item => item.requiredC4 && !tasks.some(task => task.id === item.id && ['ready', 'applied', 'cancelled'].includes(task.status)));
	if (required) { return { phase: 'diagrams', nextTaskId: required.id }; }
	return { phase: 'review' };
}

interface MandatoryC4ScheduleState {
	plan?: DiagramPlan;
	tasks: (DiagramProjectTask & { intent: string; previewedProposalId?: string })[];
	featureWorkflow?: true;
	featureCatalog?: DiagramFeatureCatalog;
	featurePlans?: DiagramFeaturePlan[];
	publication?: { status: string };
	proposals?: DiagramProposal[];
}

/** Recover a prior C4 view when a missing governed scope or subject binding prevents an exact coverage match. */
function mandatoryC4RepairViews(model: SemanticModelV4, viewKind: 'c4Container' | 'c4Component', subjectId: string | undefined, nonGovernedContainerIds: ReadonlySet<string>): { views: ModelView[]; candidateSubjectId?: string } {
	const views = model.views.filter(view => view.kind === viewKind).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
	const exact = subjectId ? views.filter(view => view.subjectId === subjectId) : [];
	if (exact.length) { return { views: exact }; }
	const eligible = new Set(model.semantics.elements.filter(element => viewKind === 'c4Container' ? element.kind === 'system' && element.scope !== 'external' : element.kind === 'container').map(element => element.id));
	const candidates = views.flatMap(view => {
		// Never rebind a view explicitly scoped to a different system or container.
		if (subjectId && view.subjectId) { return []; }
		const possible = view.subjectId ? [view.subjectId].filter(id => eligible.has(id)) : view.nodes.map(node => node.elementId).filter(id => eligible.has(id) && !view.contextIds?.includes(id));
		return possible.length === 1 && (!subjectId || possible[0] === subjectId) ? [{ view, subjectId: possible[0] }] : [];
	});
	// A sole shared, unbound container view with runtime nodes can be repaired in place even
	// before the software system itself has been identified. Do not infer any system identity.
	if (!subjectId && viewKind === 'c4Container' && !candidates.length && views.length === 1) {
		const view = views[0];
		const inside = model.semantics.elements.filter(element => view.nodes.some(node => node.elementId === element.id) && !view.contextIds?.includes(element.id));
		const containers = inside.filter(element => element.kind === 'container');
		if (!view.featureId && !view.subjectId && !inside.some(element => element.kind === 'system') && containers.length && containers.every(element => nonGovernedContainerIds.has(element.id))) { return { views: [view] }; }
	}
	// If different subjects are plausible, leave discovery to the source-grounded task.
	if (new Set(candidates.map(candidate => candidate.subjectId)).size !== 1) { return { views: [] }; }
	const shared = candidates.filter(candidate => !candidate.view.featureId);
	const preferred = shared.length ? shared : candidates;
	if (preferred.length !== 1) { return { views: [] }; }
	return { views: [preferred[0].view], candidateSubjectId: preferred[0].subjectId };
}

/** Append source-grounded C4 completion work after all ordinary drafts, preserving replay order and resumable IDs. */
export function scheduleMandatoryC4Diagrams(model: SemanticModelV4, state: MandatoryC4ScheduleState): boolean {
	if (!state.plan || state.publication?.status === 'applied' && !projectDrafts(state.proposals ?? []).length) { return false; }
	const ordinary = state.plan.items.filter(item => !item.requiredC4);
	if (ordinary.some(item => !state.tasks.some(task => task.id === item.id && ['ready', 'applied', 'cancelled'].includes(task.status)))) { return false; }
	if (state.featureWorkflow && (!state.featureCatalog || [undefined, ...state.featureCatalog.features.map(feature => feature.id)].some(featureId => !state.featurePlans?.some(plan => plan.featureId === featureId)))) { return false; }
	const items = structuredClone(state.plan.items);
	const coverage = getMandatoryC4Coverage(model);
	const groups = Map.groupBy(coverage, gap => `${gap.viewKind}:${gap.subjectId ?? 'architecture'}`);
	const nonGovernedContainerIds = new Set(coverage.flatMap(gap => gap.code === 'mandatoryC4ArchitectureMissing' && gap.viewKind === 'c4Component' && gap.subjectId ? [gap.subjectId] : []));
	const needsSuccessor = (task: DiagramProjectTask | undefined): boolean => !!task && (['ready', 'applied'].includes(task.status) || task.status === 'cancelled' && (!!task.proposalId || task.gaps.includes('mandatoryC4CoverageSatisfiedOrSubjectOutOfScope')));
	let changed = false;
	for (const [key, gaps] of groups) {
		const { viewKind, subjectId } = gaps[0];
		const subject = model.semantics.elements.find(element => element.id === subjectId);
		const { views, candidateSubjectId } = mandatoryC4RepairViews(model, viewKind, subjectId, nonGovernedContainerIds);
		const existing = views.find(view => !view.featureId) ?? views[0];
		const requiredElementIds = [...new Set([
			...(subjectId ? [subjectId] : []),
			...model.semantics.elements.filter(element => model.foundation.ownership.some(entry => entry.role === 'architecture' && entry.ownerId === subjectId && entry.elementId === element.id) && acceptsNotationElement(viewKind, element) && (viewKind !== 'c4Component' || element.kind !== 'container')).map(element => element.id),
			...gaps.flatMap(gap => gap.missingElementIds)
		])].sort();
		// A completed task's proposal is replayed at its original position. Append its correction
		// so newly discovered canonical objects from later proposals remain visible to the agent.
		const pending = items.find(item => item.requiredC4 && item.viewKind === viewKind && item.requiredC4SubjectId === subjectId && !needsSuccessor(state.tasks.find(task => task.id === item.id)));
		let id = pending?.id ?? 'required-c4-' + contentHash(key);
		let item = items.find(item => item.id === id);
		while (item) {
			const previous = state.tasks.find(task => task.id === id);
			if (!previous || !needsSuccessor(previous)) { break; }
			id = 'required-c4-' + contentHash(canonicalJson({ id, proposalId: previous.proposalId ?? null, gaps }));
			item = items.find(item => item.id === id);
		}
		const task = state.tasks.find(task => task.id === id);
		// An unassigned repair can adopt the canonical view's title and target on resume.
		// The name and target of a repair with its own saved proposal must remain replayable.
		const name = task?.proposalId && item ? item.name : existing?.name ?? `${subject?.name ?? model.name} ${viewKind === 'c4Component' ? 'Components' : 'Containers'}`;
		const targetViewId = task?.proposalId ? item?.requiredC4ViewId : existing?.id;
		const candidate = candidateSubjectId && !subjectId ? ` Existing candidate system ID: ${candidateSubjectId}; verify its governed scope and ownership from source evidence.` : '';
		const target = targetViewId ? ` Update existing view ID ${targetViewId}; do not create a duplicate view.` : '';
		const intent = `Complete the mandatory ${viewKind} diagram. Subject ID: ${subjectId ?? 'not yet established; discover the governed software system from source evidence'}.${candidate} Required element IDs: ${JSON.stringify(requiredElementIds)}. Existing matching view IDs: ${JSON.stringify(views.map(view => view.id))}. Coverage gaps: ${gaps.map(gap => gap.code).join(', ')}.${target} Reuse an existing matching view and canonical identities. Save a new proposal for this task, preview its proposal ID and mark this task ready only with that proposal; supersede only this task's own saved draft, not an earlier task's proposal. Preserve existing layout, feature ownership and annotations. Include the subject boundary and every known compatible immediate architectural child. Read the actual source to identify missing runtime boundaries or internal responsibilities and declare their architecture ownership with evidence; do not fabricate components or leave a boundary-only diagram. This mandatory work cannot be cancelled or excluded.`;
		if (!item) {
			item = { id, name, viewKind, intent, rationale: 'Mandatory C4 architecture coverage and populated drill-down for every governed container.', dependsOn: [], requiredC4: true, ...(subjectId ? { requiredC4SubjectId: subjectId } : {}), ...(targetViewId ? { requiredC4ViewId: targetViewId } : {}) };
			items.push(item);
			changed = true;
		} else if (item.intent !== intent || item.name !== name || item.requiredC4ViewId !== targetViewId) {
			item.name = name;
			item.intent = intent;
			if (targetViewId) { item.requiredC4ViewId = targetViewId; }
			else { delete item.requiredC4ViewId; }
			changed = true;
		}
		if (!task) {
			state.tasks.push({ id, intent, status: 'queued', gaps: [] });
			changed = true;
		} else {
			if (task.intent !== intent) { task.intent = intent; changed = true; }
			if (task.status === 'cancelled') {
				task.status = 'queued';
				task.gaps = [];
				delete task.previewedProposalId;
				changed = true;
			}
		}
	}
	for (const item of items.filter(item => item.requiredC4 && !groups.has(`${item.viewKind}:${item.requiredC4SubjectId ?? 'architecture'}`))) {
		const task = state.tasks.find(task => task.id === item.id);
		if (task && !task.proposalId && ['queued', 'blocked', 'waitingContext', 'waitingUser'].includes(task.status)) {
			task.status = 'cancelled';
			task.gaps = ['mandatoryC4CoverageSatisfiedOrSubjectOutOfScope'];
			delete task.previewedProposalId;
			changed = true;
		}
	}
	if (changed) { state.plan = { items, revision: contentHash(canonicalJson(items)) }; }
	return changed;
}

/** Corrections occupy the original draft's position so later dependent views can be replayed. */
export function projectDrafts(proposals: DiagramProposal[]): DiagramProposal[] {
	const replacements = new Set(proposals.flatMap(proposal => proposal.supersededBy ? [proposal.supersededBy] : []));
	return proposals.filter(proposal => !replacements.has(proposal.id)).map(proposal => {
		for (let count = 0; proposal.supersededBy && count < proposals.length; count++) { proposal = proposals.find(entry => entry.id === proposal.supersededBy)!; }
		return proposal;
	}).filter(proposal => proposal.status !== 'applied' && !proposal.excludedByPlan && !proposal.discardedReason);
}

/** Replay unpublished drafts against one snapshot. A tool request often needs the same
 * staged model before and after a lookup or task update. Keep only the last replay and
 * reuse it while its ordered proposals are still the prefix of the requested drafts.
 * Proposal patches and read sets are immutable after creation; replacements have a new identity.
 */
export function createDiagramProjectStager(base: SemanticModelV4) {
	const initial = { model: base, blockers: [] as string[], blockedProposalIds: [] as string[] };
	let previous: { proposal: DiagramProposal; status: DiagramProposal['status'] }[] = [];
	let staged = initial;
	return (proposals: DiagramProposal[], beforeId?: string) => {
		const drafts = projectDrafts(proposals);
		const end = beforeId ? drafts.findIndex(proposal => proposal.id === beforeId) : -1;
		const count = end < 0 ? drafts.length : end;
		const reuse = previous.length <= count && previous.every(({ proposal, status }, index) => proposal === drafts[index] && proposal.status === status);
		if (reuse && previous.length === count) { return staged; }
		const start = reuse ? staged : initial;
		let model = start.model;
		const blockers = [...start.blockers], blockedProposalIds = [...start.blockedProposalIds];
		for (let index = reuse ? previous.length : 0; index < count; index++) {
			const proposal = drafts[index];
			try { model = applyDiagramProposal(model, proposal); }
			catch (error) { blockers.push(`${proposal.id}: ${error instanceof Error ? error.message : String(error)}`); blockedProposalIds.push(proposal.id); }
		}
		previous = drafts.slice(0, count).map(proposal => ({ proposal, status: proposal.status }));
		staged = { model, blockers, blockedProposalIds };
		return staged;
	};
}

/** Rebuild the unpublished model once, for example when reading lock-free progress. */
export function stageDiagramProject(base: SemanticModelV4, proposals: DiagramProposal[], beforeId?: string) {
	return createDiagramProjectStager(base)(proposals, beforeId);
}

/** Plans are bounded dependency graphs, ordered from context toward detail. */
export function validateDiagramPlan(items: DiagramPlanItem[], catalog?: DiagramFeatureCatalog): DiagramPlan {
	if ((!catalog && !items.length) || items.length > (catalog ? 100 : 40) || new Set(items.map(item => item.id)).size !== items.length) { throw new Error('invalidDiagramPlan'); }
	const groups = new Map([undefined, ...catalog?.features.map(feature => feature.id) ?? []].map((id, index) => [id, index]));
	if (items.some(item => !groups.has(item.featureId))) { throw new Error('unknownPlannedFeature'); }
	const byId = new Map(items.map(item => [item.id, item]));
	const visited = new Set<string>(), active = new Set<string>();
	const visit = (id: string) => {
		const item = byId.get(id);
		if (!item) { throw new Error('unknownPlanDependency:' + id); }
		if (active.has(id)) { throw new Error('diagramPlanCycle:' + id); }
		if (visited.has(id)) { return; }
		active.add(id);
		for (const dependency of [...item.dependsOn, ...(item.parentId ? [item.parentId] : [])]) {
			const prerequisite = byId.get(dependency);
			if (prerequisite && groups.get(prerequisite.featureId)! > groups.get(item.featureId)!) { throw new Error('diagramDependencyOrder:' + dependency); }
			visit(dependency);
		}
		active.delete(id); visited.add(id);
	};
	for (const item of [...items].sort((a, b) => groups.get(a.featureId)! - groups.get(b.featureId)!)) { visit(item.id); }
	const ordered = [...visited].map(id => byId.get(id)!);
	return { revision: contentHash(canonicalJson(ordered)), items: structuredClone(ordered) };
}

/** A final review includes every live draft and accounts for every planned view, including explicit exclusions. */
export function diagramProjectBlockers(plan: DiagramPlan | undefined, tasks: DiagramProjectTask[], proposals: DiagramProposal[]): string[] {
	if (!plan) { return ['diagramPlanRequired']; }
	const drafts = projectDrafts(proposals), blockers: string[] = [];
	if (!drafts.length && tasks.some(task => task.status === 'applied') && plan.items.every(item => tasks.some(task => task.id === item.id && ['applied', 'cancelled'].includes(task.status)))) { return []; }
	if (!drafts.length) { blockers.push('noDiagramDrafts'); }
	for (const item of plan.items) {
		const task = tasks.find(task => task.id === item.id);
		if (task?.status === 'applied') { continue; }
		if (task?.status === 'cancelled' && task.gaps.length) { continue; }
		const proposal = drafts.find(proposal => proposal.id === task?.proposalId);
		if (!task || task.status !== 'ready' || !proposal || proposal.status !== 'ready' || !proposal.patch.some(patch => patch.collection === 'views' && (patch.value as ModelView | null)?.kind === item.viewKind && (patch.value as ModelView).name === item.name)) { blockers.push('plannedDiagramIncomplete:' + item.id); }
	}
	const assigned = tasks.filter(task => task.status === 'ready' && plan.items.some(item => item.id === task.id)).map(task => task.proposalId);
	if (new Set(assigned).size !== assigned.length) { blockers.push('duplicatePlannedProposal'); }
	for (const draft of drafts) {
		if (draft.status !== 'ready') { blockers.push('invalidDraft:' + draft.id); }
		if (!plan.items.some(item => tasks.some(task => task.id === item.id && task.proposalId === draft.id && task.status === 'ready'))) { blockers.push('unplannedDraft:' + draft.id); }
	}
	return blockers;
}

/** Collapse sequential writes into one review diff; publication still verifies/replays each original draft. */
export function diagramProjectProposal(baseRevision: string, plan: DiagramPlan | undefined, tasks: DiagramProjectTask[], proposals: DiagramProposal[], blockers: string[], featureState?: object): DiagramProposal {
	const drafts = projectDrafts(proposals), patches = new Map<string, ModelPatch>();
	for (const draft of drafts) {
		for (const patch of draft.patch) {
			const key = patch.collection + ':' + patch.id, previous = patches.get(key);
			patches.set(key, { ...patch, before: previous ? previous.before : patch.before });
		}
	}
	const seal = contentHash(canonicalJson({ baseRevision, plan: plan ?? null, tasks, ...(featureState ? { featureState } : {}), drafts: drafts.map(draft => ({ id: draft.id, fingerprint: draft.fingerprint, status: draft.status, patch: draft.patch, readSet: draft.readSet, readEvidenceIds: draft.readEvidenceIds, queryIds: draft.queryIds })) }));
	return { version: 2, id: seal, fingerprint: seal, baseSemanticRevision: baseRevision, aliases: {}, readSet: [], readEvidenceIds: [...new Set(drafts.flatMap(draft => draft.readEvidenceIds))], queryIds: [...new Set(drafts.flatMap(draft => draft.queryIds))], patch: [...patches.values()], status: blockers.length ? 'invalid' : 'ready', diagnostics: blockers.map(code => ({ code: 'contract', severity: 'error', path: '/project', args: [code] })) };
}
