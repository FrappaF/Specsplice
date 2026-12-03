import { randomUUID } from 'node:crypto';
import { lstat, readFile, realpath, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { Ajv2020 } from 'ajv/dist/2020.js';
import type { ErrorObject } from 'ajv';
import { active, atomicJson, atomicText, lock, managed, snapshotId } from '../runtime/projectStore.ts';
import { projectMetadataPath } from '../runtime/projectPaths.ts';
import { readExplorationSnapshot, writeSnapshot, type ImportSnapshot } from '../code-import/snapshot.ts';
import { importCode, type CodeImport } from '../code-import/importCode.ts';
import { contentHash, sourceFile } from '../runtime/sourceChanges.ts';
import { applyReconciliation, assertNoInterruptedOperation, operationHistory, recoverReconciliation } from '../code-import/reconciliationJournal.ts';
import { ExplorationSourceRangeError, explorationCapabilities, explorationPage, refreshExplorationAnalysis, indexScopeRevision, readExplorationSource, searchExplorationSource, sourceRole, type ExplorationCapabilities, type IndexQuery } from '../code-import/explorationIndex.ts';
import { diagramAuditToolDefinitions, diagramElementMatchGuide, diagramProposalExample, diagramSessionInstruction, diagramToolDefinitions, diagramViewCatalog, diagramViewCommandExamples, maxDiagramAuditFindings } from '../../src/vs/workbench/contrib/specsplice/common/diagramTools.ts';
import { defaultProjectDiagramExplorationBudget, getDiagramBudgetExtensionCapacity, isDiagramExplorationBudget, maximumSafeDiagramExplorationBudget, type DiagramExplorationBudget } from '../../src/vs/workbench/contrib/specsplice/common/diagramExplorationBudget.ts';
import { applyDiagramProposal, diagramModelRevision, proposeDiagramModel, type DiagramProposal, type DiagramProposalRequest } from '../../src/vs/workbench/contrib/specsplice/common/modelProposals.ts';
import { migrateSemanticModelToV5 } from '../../src/vs/workbench/contrib/specsplice/common/modelMigration.ts';
import { canonicalJson } from '../../src/vs/workbench/contrib/specsplice/common/modelSerialization.ts';
import { emptyFoundation, isSourceEvidenceModel } from '../../src/vs/workbench/contrib/specsplice/common/modelFoundation.ts';
import { type EvidenceRecord, type ModelView, type SemanticElement, type SemanticModelV4 } from '../../src/vs/workbench/contrib/specsplice/common/modelTypes.ts';
import { lookupDiagramElements, type DiagramElementLookup } from '../../src/vs/workbench/contrib/specsplice/common/diagramIdentity.ts';
import { projectDescriptiveActivity } from '../../src/vs/workbench/contrib/specsplice/common/descriptiveActivity.ts';
import { explorationReadiness, validateExploration } from '../../src/vs/workbench/contrib/specsplice/common/modelExploration.ts';
import { inspectDiagramQuality, renderDiagramPreview, type DiagramQualityDiagnostic } from '../../src/vs/workbench/contrib/specsplice/common/diagramPreview.ts';
import { getMandatoryC4Coverage } from '../../src/vs/workbench/contrib/specsplice/common/diagramC4Coverage.ts';
import { isDisclosableSource } from '../code-import/paths.ts';
import { diagramFeatureCatalog, diagramFeatureStage, diagramProjectBlockers, diagramProjectProposal, projectDrafts, scheduleMandatoryC4Diagrams, createDiagramProjectStager, stageDiagramProject, validateDiagramPlan, type DiagramFeature, type DiagramFeatureCatalog, type DiagramFeaturePlan, type DiagramPlan, type DiagramPlanItem } from './diagramProject.ts';
import { notationNodeSize } from '../../src/vs/workbench/contrib/specsplice/common/diagramLayout.ts';
import { checkpointToolAllowed, diagramCheckpointSchema, maxDiagramToolResponseBytes, sameDiagramCheckpoint, type DiagramCheckpoint } from './diagramCheckpoint.ts';
import { reusableCheckpointEvidence } from './diagramCheckpointEvidence.ts';
import { auditCorrectionContent, auditDiagram, auditDraftRevision, auditInventory, auditReuse, auditTouchesViews } from './diagramAudit.ts';
import type { CodeDiagramAuditProgress, CodeDiagramAuditReport } from '../../src/vs/workbench/contrib/specsplice/common/codeBridge.ts';

export type ExplorationBudget = DiagramExplorationBudget;
const defaultExplorationBudget: ExplorationBudget = { maxToolCalls: 80, maxReadBytes: 1024 * 1024, maxDurationMs: 30 * 60 * 1000, maxModelTurns: 8 };
type TaskState = 'queued' | 'running' | 'waitingContext' | 'waitingUser' | 'blocked' | 'ready' | 'applied' | 'cancelled';
interface ExplorationTask { id: string; intent: string; status: TaskState; gaps: string[]; proposalId?: string; previewedProposalId?: string }
const currentToolName = (name: string): string => name.replace(/^(?:ordito|ade)_/, 'specsplice_');

interface ToolReceipt { id: string; fingerprint: string; tool: string; turnId?: string; checkpoint?: DiagramCheckpoint; status: 'running' | 'complete' | 'interrupted'; inputBytes: number; outputBytes: number; durationMs?: number; diagnostics?: string[]; diagnosticDetails?: string[]; sourceRead?: { id: string; symbolId?: string }; audit?: { revision: string; viewId?: string; nextCursor?: string | null } }
interface DiagramAudit { sourceRevision: string; draftRevision: string; report: CodeDiagramAuditReport; proposals: DiagramProposal[] }
export interface DiagramExplorationSession {
	version: 2; id: string; root: string; projectId: string; created: number; model: string; workflow?: 'project'; plan?: DiagramPlan; runs?: { id: string; model: string; started: number }[];
	featureWorkflow?: true; featureCatalog?: DiagramFeatureCatalog; featurePlans?: DiagramFeaturePlan[]; catalogNeedsRefresh?: true;
	audit?: DiagramAudit;
	auditInspectionRevision?: { revision: string; draftRevision: string };
	partialAudit?: { revision: string; report: CodeDiagramAuditReport };
	budget: ExplorationBudget; usage: { toolCalls: number; readBytes: number; modelTurns: string[]; inputTokens: null; outputTokens: null; turnsObservable: boolean };
	evidence: EvidenceRecord[]; queries: IndexQuery[]; proposals: DiagramProposal[]; tasks: ExplorationTask[]; calls: ToolReceipt[];
	publication?: { proposalIds?: string[]; proposalId: string; destination: string; status: 'publishing' | 'applied' | 'rolledBack' };
}
export interface ExplorationRequest {
	action: 'open' | 'status' | 'tool' | 'publish' | 'budget' | 'review' | 'publishAll'; sessionId?: string; model?: string; budget?: ExplorationBudget; workflow?: 'project'; reviewId?: string;
	budgetIncrease?: ExplorationBudget;
	featureWorkflow?: true;
	checkpoint?: DiagramCheckpoint;
	tool?: string; arguments?: object; callId?: string; turnId?: string; proposalId?: string;
}
export interface DiagramExplorationResult {
	version: 2; sessionId: string; sourceRevision: string; indexRevision: string; semanticRevision: string;
	capabilities: ExplorationCapabilities[]; data: object; diagnostics: object[];
}
const requestValidator = new Ajv2020().compile({ type: 'object', additionalProperties: false, required: ['action'], properties: {
	workflow: { const: 'project' }, featureWorkflow: { const: true }, checkpoint: diagramCheckpointSchema, reviewId: { type: 'string', maxLength: 100 }, action: { enum: ['open', 'status', 'tool', 'publish', 'budget', 'review', 'publishAll'] }, sessionId: { type: 'string', maxLength: 100 }, model: { type: 'string', minLength: 1, maxLength: 200 }, budget: { type: 'object' }, budgetIncrease: { type: 'object' }, tool: { type: 'string', maxLength: 120 }, arguments: { type: 'object' }, callId: { type: 'string', maxLength: 300 }, turnId: { type: 'string', maxLength: 300 }, proposalId: { type: 'string', maxLength: 100 }
} });
const toolValidator = new Ajv2020({ strict: false, allErrors: true });
const validators = new Map([...diagramToolDefinitions, ...diagramAuditToolDefinitions].map(tool => [tool.name, toolValidator.compile<object>(tool.inputSchema)]));
const commandValidators = new Map(diagramToolDefinitions.find(tool => tool.name === 'specsplice_model_propose')!.inputSchema.properties!.commands.items!.oneOf!.map(schema => [String(schema.properties!.kind.const), { schema, validate: toolValidator.compile(schema) }]));
const projectQueues = new Map<string, Promise<void>>();

/** Models can search in parallel; serialize this process before taking the shared publication lock. */
async function explorationLock<T>(root: string, task: () => Promise<T>, signal: AbortSignal | undefined, waitForLock: boolean, onLockWait?: () => void): Promise<T> {
	signal?.throwIfAborted();
	const previous = projectQueues.get(root) ?? Promise.resolve();
	let release!: () => void;
	const claimant = new Promise<void>(resolve => { release = resolve; });
	// A cancelled queued request must not let a later request overtake its still-active predecessor.
	const current = previous.then(() => claimant);
	projectQueues.set(root, current);
	let cancel: (() => void) | undefined;
	try {
		if (signal) {
			await Promise.race([previous, new Promise<never>((_, reject) => {
				cancel = () => reject(signal.reason);
				signal.addEventListener('abort', cancel, { once: true });
				if (signal.aborted) { cancel(); }
			})]);
		} else { await previous; }
		signal?.throwIfAborted();
		// Allow the previous provider's MCP child to release the lock, including a normal
		// stale-lock recovery, rather than failing a resumed checkpoint on transient contention.
		return await lock(root, task, { waitMs: waitForLock ? 310_000 : 0, signal, onWait: onLockWait });
	} finally {
		if (cancel) { signal?.removeEventListener('abort', cancel); }
		release();
		void current.then(() => { if (projectQueues.get(root) === current) { projectQueues.delete(root); } });
	}
}

function featureStage(session: DiagramExplorationSession): { phase: DiagramCheckpoint['phase'] | 'review'; nextFeatureId?: string; nextTaskId?: string; nextFindingId?: string } {
	const stage = diagramFeatureStage(session.catalogNeedsRefresh ? undefined : session.featureCatalog, session.featurePlans ?? [], session.plan, session.tasks);
	if (stage.phase !== 'review' || !session.featureWorkflow || isCompletedPublication(session)) { return stage; }
	if (!session.audit) { return { phase: 'audit' }; }
	const finding = session.audit.report.findings.find(finding => !finding.resolution);
	return finding ? { phase: 'repair', nextFindingId: finding.id } : stage;
}

/** Audit repairs are replayed after the original plan, leaving its task assignments intact. */
function allProposals(session: DiagramExplorationSession): DiagramProposal[] {
	return [...session.proposals, ...session.audit?.proposals ?? []];
}

/** A saved applied receipt describes completion only until new unpublished drafts are introduced. */
function isCompletedPublication(session: DiagramExplorationSession): boolean {
	return session.publication?.status === 'applied' && !projectDrafts(allProposals(session)).length;
}

/** Resume a partially inspected draft set only while the source and diagram revisions match. */
function auditProgress(session: DiagramExplorationSession, revision: string): CodeDiagramAuditProgress {
	const inspections = session.calls.filter(call => call.status === 'complete' && !call.diagnostics?.length && call.audit?.revision === revision);
	const listings = new Map<string | undefined, { complete: boolean; offset: number; cursor?: string }>();
	const sourceReads = new Set<string>();
	for (const call of inspections) {
		const tool = currentToolName(call.tool), receipt = call.audit!;
		if (tool === 'specsplice_source_read' || tool === 'specsplice_source_search') {
			sourceReads.add(call.sourceRead?.id ?? call.fingerprint);
			continue;
		}
		if (tool !== 'specsplice_audit_diagram' && tool !== 'specsplice_audit_reuse') { continue; }
		const previous = listings.get(receipt.viewId);
		if (previous?.complete) { continue; }
		if (receipt.nextCursor === null) {
			listings.set(receipt.viewId, { complete: true, offset: previous?.offset ?? 0 });
		} else if (receipt.nextCursor) {
			const offset = Number(receipt.nextCursor.slice(receipt.nextCursor.lastIndexOf(':') + 1));
			// A retry may recompute earlier pages, possibly with a different page size. Never rewind the saved cursor.
			if (Number.isSafeInteger(offset) && offset > (previous?.offset ?? 0)) { listings.set(receipt.viewId, { complete: false, offset, cursor: receipt.nextCursor }); }
		}
	}
	const waiting = new Set(projectDrafts(session.proposals).flatMap(proposal => proposal.patch.filter(patch => patch.collection === 'views' && patch.value && !listings.get(patch.id)?.complete).map(patch => patch.id)));
	const reuse = listings.get(undefined), partial = session.partialAudit?.revision === revision ? session.partialAudit.report : undefined;
	const milestone = [...listings.values()].reduce((total, listing) => total + listing.offset + Number(listing.complete), sourceReads.size + (partial ? 1 + partial.findings.length : 0));
	return { revision, milestone, remainingViewIds: [...waiting], partialViews: [...waiting].flatMap(viewId => { const cursor = listings.get(viewId)?.cursor; return cursor ? [{ viewId, cursor }] : []; }), sourceInspected: !!sourceReads.size, reuseInspected: !!reuse?.complete, reuseCursor: reuse?.cursor };
}

/** Lock-free status reports the last checked source revision, but never progress for a changed staged diagram. */
function savedAuditProgress(session: DiagramExplorationSession, model: SemanticModelV4): CodeDiagramAuditProgress | undefined {
	const inspection = session.auditInspectionRevision;
	return featureStage(session).phase === 'audit' && inspection?.draftRevision === auditDraftRevision(model) ? auditProgress(session, inspection.revision) : undefined;
}

/** Count a page only if the reviewer has obtained every preceding page in this revision. */
function auditReceipt(session: DiagramExplorationSession, revision: string, tool: string, args: object, data: object): ToolReceipt['audit'] {
	if (tool === 'specsplice_source_read' || tool === 'specsplice_source_search' && (data as { page?: { items: object[] } }).page?.items.length) { return { revision }; }
	if (tool !== 'specsplice_audit_diagram' && tool !== 'specsplice_audit_reuse') { return undefined; }
	const { cursor, viewId } = args as { cursor?: string; viewId?: string };
	if (cursor && !session.calls.some(call => call.status === 'complete' && currentToolName(call.tool) === tool && call.audit?.revision === revision && call.audit.viewId === viewId && call.audit.nextCursor === cursor)) { return undefined; }
	const { nextCursor } = (data as { objects: { nextCursor: string | null } }).objects;
	return { revision, ...(viewId ? { viewId } : {}), nextCursor };
}

function stageTaskModel(stage: ReturnType<typeof createDiagramProjectStager>, session: DiagramExplorationSession, beforeId?: string) {
	const nextTaskId = session.featureWorkflow ? featureStage(session).nextTaskId : undefined;
	const index = nextTaskId ? session.tasks.findIndex(task => task.id === nextTaskId) : -1;
	const following = index < 0 ? undefined : projectDrafts(session.proposals).find(proposal => session.tasks.slice(index + 1).some(task => task.proposalId === proposal.id))?.id;
	return stage(session.proposals, beforeId ?? following).model;
}

function featureSessionSummary(session: DiagramExplorationSession) {
	return session.featureWorkflow ? { featureWorkflow: true as const, ...(session.featureCatalog ? { featureCatalog: session.featureCatalog } : {}), featurePlans: session.featurePlans ?? [], ...featureStage(session), ...(session.audit ? { auditReport: session.audit.report } : {}) } : undefined;
}

function projectBlockers(session: DiagramExplorationSession): string[] {
	const blockers = diagramProjectBlockers(session.plan, session.tasks, session.proposals);
	if (session.featureWorkflow) {
		const stage = featureStage(session);
		if (stage.phase === 'discovery') { blockers.unshift('featureCatalogRequired'); }
		else if (stage.phase === 'planning') { blockers.unshift('featureDiagramPlanRequired:' + (stage.nextFeatureId ?? 'system')); }
		else if (stage.phase === 'audit') { blockers.unshift('diagramAuditRequired'); }
		else if (stage.phase === 'repair') { blockers.unshift('diagramAuditRepairRequired:' + stage.nextFindingId); }
	}
	return blockers;
}

function mandatoryC4Blockers(session: DiagramExplorationSession, model: SemanticModelV4): string[] {
	return session.workflow === 'project' && !isCompletedPublication(session) ? getMandatoryC4Coverage(model).map(gap => `${gap.code}:${gap.subjectId ?? 'architecture'}`) : [];
}

function sessionSummary(session: DiagramExplorationSession, blockers: string[]) {
	const measuredAt = Date.now(), elapsedMs = Math.max(0, measuredAt - session.created);
	const stage = featureStage(session);
	const checkpointFailures = session.calls.filter(call => call.checkpoint && sameDiagramCheckpoint(stage, call.checkpoint) && call.status === 'complete' && call.diagnostics?.length).slice(-3).map(call => ({ tool: currentToolName(call.tool), diagnostics: savedReceiptDiagnostics(call).slice(0, 2) }));
	return { sessionId: session.id, model: session.model, workflow: session.workflow, ...featureSessionSummary(session), ...(checkpointFailures.length ? { checkpointFailures } : {}), plan: session.plan, batch: session.workflow === 'project' ? { blockers: [...blockers, ...projectBlockers(session)] } : undefined, budget: session.budget, budgetWindow: { started: session.created, measuredAt, elapsedMs, remainingMs: Math.max(0, session.budget.maxDurationMs - elapsedMs) }, usage: session.usage, budgetStatus: { exhausted: [session.usage.toolCalls >= session.budget.maxToolCalls ? 'calls' : '', session.usage.readBytes >= session.budget.maxReadBytes ? 'bytes' : '', elapsedMs >= session.budget.maxDurationMs ? 'duration' : '', session.usage.turnsObservable && session.usage.modelTurns.length >= session.budget.maxModelTurns ? 'turns' : ''].filter(Boolean) }, tasks: session.tasks, proposals: allProposals(session).filter(proposal => !proposal.supersededBy && !proposal.excludedByPlan && !proposal.discardedReason).map(proposal => ({ id: proposal.id, status: proposal.status, diagnostics: proposal.diagnostics, views: proposal.patch.filter(patch => patch.collection === 'views' && patch.value !== null).map(patch => patch.value) })), instruction: diagramSessionInstruction };
}

/** Only the proposal linked to the active task can advance its checkpoint, even when repairing an existing view. */
function checkpointRequiredAction(task: ExplorationTask, proposal: Pick<DiagramProposal, 'status'> | undefined, validationFailure?: string) {
	const taskId = task.id;
	const proposalId = task.proposalId;
	if (task.status !== 'running') {
		return { tool: 'specsplice_task_update', taskId, instruction: 'Mark this task running before preparing or resuming its draft.' };
	}
	if (!proposalId || proposal?.status !== 'ready' || validationFailure) {
		return { tool: 'specsplice_model_propose', taskId, ...(proposalId ? { proposalId } : {}), ...(validationFailure ? { validationFailure } : {}), instruction: proposalId ? 'Replace this task’s linked proposal with a fresh proposalId using supersedes. Keep canonical view and element IDs.' : 'Submit a NEW proposalId with this taskId. Reuse the existing canonical view ID when repairing a view, not the proposalId of a completed task. Do not supersede another task’s proposal.' };
	}
	if (task.previewedProposalId !== proposalId) {
		return { tool: 'specsplice_view_preview', taskId, proposalId, instruction: 'Preview this task’s linked proposal and address its diagnostics.' };
	}
	return { tool: 'specsplice_task_update', taskId, proposalId, instruction: 'Mark this task ready with its linked, successfully previewed proposalId.' };
}

/** A fresh provider turn sees the active plan and compact canonical references to earlier work. */
function checkpointInspection(session: DiagramExplorationSession, summary: ReturnType<typeof sessionSummary>, model: SemanticModelV4) {
	const stage = featureStage(session);
	const currentFeature = session.featureCatalog?.features.find(feature => feature.id === stage.nextFeatureId);
	const task = session.tasks.find(task => task.id === stage.nextTaskId);
	const item = session.plan?.items.find(item => item.id === stage.nextTaskId);
	const draft = task?.proposalId ? summary.proposals.find(proposal => proposal.id === task.proposalId) : undefined;
	// An interrupted legacy task may have a ready, previewed draft that predates the
	// C4 scope checks. Direct it to repair instead of repeating a rejected ready update.
	let validationFailure: string | undefined;
	if (item && draft?.status === 'ready' && (item.viewKind === 'c4Container' || item.viewKind === 'c4Component')) {
		const proposal = session.proposals.find(entry => entry.id === draft.id)!;
		try { validateFeatureProposal(model, session.featureCatalog!, item, proposal); }
		catch (error) { validationFailure = error instanceof Error ? error.message : 'invalidC4Draft'; }
	}
	// Plan IDs identify tasks, not semantic objects. Supply the canonical views of completed
	// prerequisites so a detail view can reuse the correct subject from its parent draft.
	const prerequisites = [...new Set([...(item?.parentId ? [item.parentId] : []), ...item?.dependsOn ?? []])].slice(0, 12).flatMap(taskId => {
		const prerequisite = session.tasks.find(task => task.id === taskId && ['ready', 'applied'].includes(task.status));
		const proposal = session.proposals.find(proposal => proposal.id === prerequisite?.proposalId);
		if (!prerequisite || !proposal) { return []; }
		const views = model.views.filter(view => proposal.patch.some(patch => patch.collection === 'views' && patch.id === view.id)).map(view => ({ id: view.id, name: view.name, kind: view.kind, ...(view.subjectId ? { subjectId: view.subjectId } : {}), elementIds: view.nodes.map(node => node.elementId) }));
		return [{ taskId, status: prerequisite.status, proposalId: proposal.id, views }];
	});
	return {
		...stage, currentFeature,
		features: session.featureCatalog?.features.map(({ id, name, dependsOn, elementId }) => ({ id, name, dependsOn, elementId })),
		plan: session.plan?.items.map(item => item.id === stage.nextTaskId ? item : { id: item.id, name: item.name, viewKind: item.viewKind, featureId: item.featureId }),
		task, draft, ...(task ? { requiredAction: checkpointRequiredAction(task, draft, validationFailure) } : {}), prerequisites,
		reusableObjects: { elements: model.semantics.elements.length, relations: model.semantics.relations.length },
		blockers: summary.batch?.blockers.slice(0, 12), budgetStatus: summary.budgetStatus, checkpointFailures: summary.checkpointFailures
	};
}

/** Keep bounded error details for a resumed provider turn and the local progress UI. */
function receiptDiagnosticDetails(diagnostics: object[]): string[] {
	return diagnostics.slice(0, 8).map(diagnostic => {
		const { code, field, requirement } = diagnostic as { code?: string; field?: string; requirement?: string };
		return [String(code ?? 'toolFailure').slice(0, 240), field?.slice(0, 160), requirement?.slice(0, 200)].filter(Boolean).join(' — ');
	});
}

function savedReceiptDiagnostics(call: ToolReceipt): string[] {
	return (call.diagnosticDetails ?? call.diagnostics ?? []).slice(0, 8).map(detail => detail.slice(0, 600));
}

function elementMatchDiagnostics(query: DiagramModelQuery, path: string): object[] {
	if (!query.match) { return []; }
	const conflict = query.collection !== 'elements' ? 'collection' : (['id', 'relatedTo', 'cursor'] as const).find(field => query[field] !== undefined);
	return conflict ? [{ code: 'invalidElementLookup', field: path + '/' + conflict, requirement: diagramElementMatchGuide, recoverable: true }] : [];
}

/** Select the command's actual union branch instead of reporting an unrelated merge schema. */
function argumentDiagnostics(tool: string, args: object): object[] {
	const validate = validators.get(tool);
	if (!validate) { return [{ code: 'unsupportedTool', recoverable: true }]; }
	if (validate(args)) {
		if (tool === 'specsplice_model_query') { return elementMatchDiagnostics(args as DiagramModelQuery, ''); }
		if (tool === 'specsplice_model_query_batch') { return (args as { queries: DiagramModelQuery[] }).queries.flatMap((query, index) => elementMatchDiagnostics(query, '/queries/' + index)); }
		return [];
	}
	const diagnostic = (error: ErrorObject, prefix = '') => ({ code: 'invalidToolArguments', field: prefix + error.instancePath, requirement: error.message ?? '', keyword: error.keyword, details: error.params, recoverable: true });
	const { commands, proposals } = args as { commands?: unknown; proposals?: ({ commands?: unknown } | null)[] };
	const commandLists = tool === 'specsplice_model_propose' ? [{ path: '/commands', commands }] : tool === 'specsplice_audit_repair' && Array.isArray(proposals) ? proposals.map((proposal, index) => ({ path: `/proposals/${index}/commands`, commands: proposal?.commands })) : [];
	const nestedCommand = /^(?:\/proposals\/\d+)?\/commands\/\d+(\/|$)/;
	const result: object[] = (validate.errors ?? []).filter(error => !commandLists.length || !nestedCommand.test(error.instancePath)).map(error => diagnostic(error));
	for (const list of commandLists) {
		if (!Array.isArray(list.commands)) { continue; }
		for (const [index, command] of list.commands.entries()) {
			const path = `${list.path}/${index}`;
			const kind = command && typeof command === 'object' && Object.hasOwn(command, 'kind') ? (command as { kind: unknown }).kind : undefined;
			const branch = typeof kind === 'string' ? commandValidators.get(kind) : undefined;
			if (!branch) { result.push({ code: 'invalidToolArguments', field: path + '/kind', requirement: 'Choose a command kind and use its nested shape.', allowedValues: [...commandValidators.keys()], example: diagramProposalExample.commands[0], recoverable: true }); }
			else if (!branch.validate(command)) { result.push(...(branch.validate.errors ?? []).slice(0, 4).map((error, indexInCommand) => ({ ...diagnostic(error, path), ...(indexInCommand === 0 ? { expected: branch.schema } : {}) }))); }
		}
	}
	return result.slice(0, 8);
}
function budget(value: ExplorationBudget): ExplorationBudget {
	if (!isDiagramExplorationBudget(value)) { throw new Error('invalidSessionBudget'); }
	return structuredClone(value);
}

/** Apply a validated increment under the session lock, retaining all consumed usage. */
function extendBudget(session: DiagramExplorationSession, increase: ExplorationBudget, now: number): void {
	const keys = Object.keys(maximumSafeDiagramExplorationBudget) as (keyof ExplorationBudget)[];
	if (!keys.every(key => Number.isSafeInteger(increase[key]) && increase[key] >= 0) || !keys.some(key => increase[key] > 0)) { throw new Error('invalidSessionBudgetIncrease'); }
	const elapsedMs = Math.max(0, now - session.created);
	const remainingMs = Math.max(0, session.budget.maxDurationMs - elapsedMs);
	const capacity = getDiagramBudgetExtensionCapacity(session.budget, session.usage, remainingMs);
	if (keys.some(key => increase[key] > capacity[key])) { throw new Error('sessionBudgetIncreaseExceedsLimit'); }
	const current = session.budget;
	const usage = session.usage;
	const next = budget({
		maxToolCalls: increase.maxToolCalls ? Math.max(current.maxToolCalls, usage.toolCalls) + increase.maxToolCalls : current.maxToolCalls,
		maxReadBytes: increase.maxReadBytes ? Math.max(current.maxReadBytes, usage.readBytes) + increase.maxReadBytes : current.maxReadBytes,
		maxDurationMs: increase.maxDurationMs ? remainingMs + increase.maxDurationMs : current.maxDurationMs,
		maxModelTurns: increase.maxModelTurns ? Math.max(current.maxModelTurns, usage.modelTurns.length) + increase.maxModelTurns : current.maxModelTurns,
	});
	session.budget = next;
	if (increase.maxDurationMs) { session.created = now; }
}
async function sessionPath(root: string, id: string): Promise<string> {
	if (!snapshotId(id)) { throw new Error('invalidSessionId'); }
	return join(await managed(root, 'exploration'), id + '.json');
}
const maxSessionBytes = 16 * 1024 * 1024;
function serializeSession(session: DiagramExplorationSession): string {
	const content = JSON.stringify(session) + '\n';
	if (Buffer.byteLength(content) > maxSessionBytes) { throw new Error('sessionStorageLimit'); }
	return content;
}
async function save(session: DiagramExplorationSession): Promise<void> {
	await atomicText(await sessionPath(session.root, session.id), serializeSession(session));
}
export async function readExplorationSession(root: string, id: string): Promise<DiagramExplorationSession> {
	const path = await sessionPath(root, id), info = await lstat(path);
	if (!info.isFile() || info.isSymbolicLink() || info.size > maxSessionBytes || await realpath(path) !== path) { throw new Error('invalidSessionArtifact'); }
	const value = JSON.parse(await readFile(path, 'utf8')) as DiagramExplorationSession;
	if (value.version !== 2 || value.id !== id || value.root !== root || !Array.isArray(value.proposals) || !Array.isArray(value.evidence) || !Array.isArray(value.calls)) { throw new Error('invalidSessionArtifact'); }
	budget(value.budget); return value;
}
function architecture(snapshot: ImportSnapshot): SemanticModelV4 {
	// The untouched syntax projection remains in the index. It is not the architecture model.
	if (isSourceEvidenceModel(snapshot.model) && canonicalJson(snapshot.model) === canonicalJson(snapshot.state.model)) { return { version: 5, id: snapshot.model.id, name: snapshot.model.name, semantics: { elements: [], relations: [] }, views: [], codeMappings: [], verifications: [], foundation: { ...emptyFoundation(), evidence: [] } }; }
	return migrateSemanticModelToV5(snapshot.model);
}
async function verifyProposal(state: CodeImport, session: DiagramExplorationSession, proposal: DiagramProposal): Promise<void> {
	await verifyKnownEvidence(state, session, proposal.readEvidenceIds);
	for (const id of proposal.queryIds) { const query = session.queries.find(entry => entry.id === id); if (!query || query.revision !== indexScopeRevision(state, query.filePrefix)) { throw new Error('staleQuery:' + id); } }
}

async function verifyKnownEvidence(state: CodeImport, session: DiagramExplorationSession, ids: string[]): Promise<void> {
	if (!ids.length) { return; }
	const requested = new Set(ids);
	const records = session.evidence.filter(record => requested.delete(record.id));
	if (requested.size) { throw new Error('missingEvidence'); }
	const included = new Set(state.files.filter(file => file.status !== 'excluded').map(file => file.file));
	for (const [file, entries] of Map.groupBy(records, record => record.file)) {
		if (!included.has(file) || !isDisclosableSource(file)) { throw new Error('evidenceOutsideScope:' + entries[0].id); }
		const { content } = await sourceFile(state.sourceRoot, file);
		const revision = contentHash(content);
		for (const entry of entries) {
			if (entry.revision !== revision || entry.end > content.length) { throw new Error('staleEvidence:' + entry.id); }
		}
	}
}

async function saveFeatureCatalog(state: CodeImport, model: SemanticModelV4, session: DiagramExplorationSession, features: DiagramFeature[]) {
	if (!session.featureWorkflow) { throw new Error('featureWorkflowRequired'); }
	const current = session.featureCatalog?.features ?? [];
	const catalog = diagramFeatureCatalog(features.map(feature => {
		const prior = current.find(entry => entry.id === feature.id);
		if (prior?.elementId && feature.elementId && feature.elementId !== prior.elementId) { throw new Error('featureIdentityChanged:' + feature.id); }
		const elementId = feature.elementId ?? prior?.elementId;
		if (elementId && !model.semantics.elements.some(element => element.id === elementId && element.kind === 'feature')) { throw new Error('unknownFeatureElement:' + elementId); }
		return { ...feature, ...(elementId ? { elementId } : {}) };
	}));
	if (session.featurePlans?.length && canonicalJson(current.map(({ id, dependsOn }) => ({ id, dependsOn }))) !== canonicalJson(catalog.features.map(({ id, dependsOn }) => ({ id, dependsOn })))) { throw new Error('featurePlanAlreadyStarted'); }
	await verifyKnownEvidence(state, session, [...new Set(catalog.features.flatMap(feature => feature.evidenceIds))]);
	session.featureCatalog = catalog;
	delete session.catalogNeedsRefresh;
	return featureSessionSummary(session);
}

function saveFeaturePlan(session: DiagramExplorationSession, input: { featureId?: string; items: DiagramPlanItem[]; gaps?: string[] }): void {
	if (!session.featureCatalog) { throw new Error('featureCatalogRequired'); }
	const stage = featureStage(session);
	if (stage.phase !== 'planning' || stage.nextFeatureId !== input.featureId) { throw new Error('featurePlanOutOfOrder:' + (stage.nextFeatureId ?? 'system')); }
	const gaps = input.gaps ?? [];
	if (!input.items.length && !gaps.some(gap => gap.trim())) { throw new Error('featurePlanExclusionReasonRequired'); }
	if (input.items.some(item => item.featureId !== undefined && item.featureId !== input.featureId)) { throw new Error('featurePlanScopeMismatch'); }
	const items = input.items.map(item => input.featureId ? { ...item, featureId: input.featureId } : item);
	session.plan = validateDiagramPlan([...(session.plan?.items ?? []), ...items], session.featureCatalog);
	(session.featurePlans ??= []).push({ ...(input.featureId ? { featureId: input.featureId } : {}), gaps });
	session.tasks = session.plan.items.map(item => session.tasks.find(task => task.id === item.id) ?? { id: item.id, intent: item.intent, status: 'queued', gaps: [] });
}

function validateFeatureProposal(model: SemanticModelV4, catalog: DiagramFeatureCatalog, item: DiagramPlanItem, proposal: DiagramProposal, candidate = model): void {
	const view = proposal.patch.find(patch => patch.collection === 'views' && patch.value)?.value as ModelView | undefined;
	if (!view || view.name !== item.name || view.kind !== item.viewKind) { throw new Error('plannedProposalScopeMismatch'); }
	if (item.requiredC4) {
		if (item.requiredC4SubjectId && view.subjectId !== item.requiredC4SubjectId) { throw new Error('mandatoryC4SubjectMismatch'); }
		if (item.requiredC4ViewId && view.id !== item.requiredC4ViewId) { throw new Error('mandatoryC4ViewMismatch'); }
	}
	// Descriptive source models have no blueprint, so the blueprint contract does not
	// validate C4 scope. Validate each new C4 draft here, not every historical draft on
	// resume: legacy incomplete diagrams must remain replayable and repairable.
	if (proposal.status === 'ready' && (view.kind === 'c4Container' || view.kind === 'c4Component')) {
		if (!view.subjectId || !view.contextIds || !view.nodes.some(node => node.elementId === view.subjectId)) { throw new Error('mandatoryC4ScopeRequired'); }
		const subject = candidate.semantics.elements.find(element => element.id === view.subjectId);
		if (view.kind === 'c4Container' ? subject?.kind !== 'system' || subject.scope !== 'governed' : subject?.kind !== 'container') { throw new Error('mandatoryC4DiagramIncomplete:mandatoryC4ArchitectureMissing'); }
		const owners = new Map(candidate.foundation.ownership.filter(entry => entry.role === 'architecture').map(entry => [entry.elementId, entry.ownerId]));
		if (view.kind === 'c4Component') {
			const visited = new Set([view.subjectId]);
			let ownerId = owners.get(view.subjectId), system: SemanticElement | undefined;
			while (ownerId && !visited.has(ownerId)) {
				visited.add(ownerId);
				const owner = candidate.semantics.elements.find(element => element.id === ownerId);
				if (owner?.kind === 'system') { system = owner; break; }
				ownerId = owners.get(ownerId);
			}
			if (system?.scope !== 'governed') { throw new Error('mandatoryC4DiagramIncomplete:mandatoryC4ArchitectureMissing'); }
		}
		if (view.nodes.some(node => node.elementId !== view.subjectId && !view.contextIds!.includes(node.elementId) && owners.get(node.elementId) !== view.subjectId)) { throw new Error('mandatoryC4DiagramIncomplete:mandatoryC4ArchitectureMissing'); }
		if (item.requiredC4 || !item.featureId) {
			// Evaluate this particular shared view, so an older complete sibling cannot
			// mask an incomplete overview. Feature details may show a narrower scope.
			const scoped = { ...candidate, views: candidate.views.filter(entry => entry.kind !== view.kind || entry.subjectId !== view.subjectId || entry.id === view.id) };
			const missing = getMandatoryC4Coverage(scoped).filter(gap => gap.viewKind === view.kind && (!gap.subjectId || gap.subjectId === view.subjectId));
			if (missing.length) { throw new Error('mandatoryC4DiagramIncomplete:' + [...new Set(missing.map(gap => gap.code))].join(',')); }
		}
	}
	if (item.requiredC4) { return; }
	if (!item.featureId) {
		if (view.featureId) { throw new Error('plannedProposalScopeMismatch'); }
		return;
	}
	const feature = catalog.features.find(entry => entry.id === item.featureId)!;
	const element = (proposal.patch.find(patch => patch.collection === 'elements' && patch.id === view.featureId)?.value ?? model.semantics.elements.find(element => element.id === view.featureId)) as SemanticElement | undefined;
	const matchesCatalog = element && (feature.elementId ? feature.elementId === element.id : element.name.trim().toLowerCase() === feature.name.trim().toLowerCase() && feature.evidenceIds.some(id => proposal.readEvidenceIds.includes(id)));
	if (!element || element.kind !== 'feature' || !matchesCatalog || catalog.features.some(entry => entry.id !== feature.id && entry.elementId === element.id)) { throw new Error('featureElementMismatch:' + item.featureId); }
}

function reopenAffectedTasks(state: CodeImport, session: DiagramExplorationSession, blockedProposalIds: string[]): void {
	if (!session.featureWorkflow) { return; }
	const revisions = new Map(state.files.filter(file => file.status !== 'excluded').map(file => [file.file, file.revision]));
	const evidence = new Map(session.evidence.map(record => [record.id, record]));
	const queries = new Map(session.queries.map(query => [query.id, query]));
	const staleEvidence = (id: string) => { const record = evidence.get(id); return !record || revisions.get(record.file) !== record.revision; };
	if (session.featureCatalog?.features.some(feature => feature.evidenceIds.some(staleEvidence))) { session.catalogNeedsRefresh = true; }
	else { delete session.catalogNeedsRefresh; }
	for (const task of session.tasks.filter(task => task.status === 'ready')) {
		const proposal = session.proposals.find(proposal => proposal.id === task.proposalId);
		if (!proposal || blockedProposalIds.includes(proposal.id) || proposal.readEvidenceIds.some(staleEvidence) || proposal.queryIds.some(id => {
			const query = queries.get(id); return !query || query.revision !== indexScopeRevision(state, query.filePrefix);
		})) { task.status = 'blocked'; task.gaps = ['checkpointNeedsRepair']; delete task.previewedProposalId; }
	}
	const { nextTaskId } = featureStage(session);
	for (const task of session.tasks.filter(task => task.status === 'running' && task.id !== nextTaskId)) {
		task.status = 'blocked'; task.gaps = ['earlierCheckpointNeedsRepair']; delete task.previewedProposalId;
	}
}

class CheckpointProposalError extends Error {
	readonly requirement: string;
	constructor(code: string, requirement: string) { super(code); this.requirement = requirement; }
}

function verifyTaskProgress(session: DiagramExplorationSession, task: ExplorationTask, item: DiagramPlanItem): void {
	const stage = featureStage(session);
	if (stage.phase === 'discovery') { throw new Error('featureCatalogRequired'); }
	const previous = session.tasks.find(entry => entry.id === task.id)!;
	const reopening = task.status === 'running' && previous.status === 'ready' || task.status === 'queued' && previous.status === 'cancelled';
	if (reopening) {
		if (session.tasks.some(entry => entry.status === 'running' && entry.id !== task.id)) { throw new Error('anotherDiagramTaskRunning'); }
		return;
	}
	if (item.id !== stage.nextTaskId) { throw new Error('diagramTaskOutOfOrder:' + (stage.nextTaskId ?? 'none')); }
	if (task.proposalId && task.proposalId !== previous.proposalId) {
		if (item.requiredC4) { throw new CheckpointProposalError('plannedProposalNotReady', previous.proposalId ? `Use this task’s linked proposalId ${previous.proposalId}, not another task’s proposal.` : 'Create a fresh specsplice_model_propose with the active taskId, reusing the canonical view ID, not another task’s proposalId.'); }
		throw new Error('plannedProposalNotReady');
	}
	if (task.status === 'ready' && (!task.proposalId || previous.previewedProposalId !== task.proposalId)) {
		if (item.requiredC4) { throw new CheckpointProposalError('plannedProposalNotPreviewed', task.proposalId ? `Preview this task’s linked proposalId ${task.proposalId} before marking it ready.` : 'Create and preview a proposal linked to this task before marking it ready.'); }
		throw new Error('plannedProposalNotPreviewed');
	}
}
const transitions: Record<TaskState, TaskState[]> = {
	queued: ['running', 'cancelled'], running: ['waitingContext', 'waitingUser', 'blocked', 'ready', 'cancelled'], waitingContext: ['running', 'blocked', 'cancelled'], waitingUser: ['running', 'cancelled'], blocked: ['running', 'cancelled'], ready: ['running', 'applied', 'cancelled'], applied: ['running'], cancelled: ['queued']
};
function updateTask(session: DiagramExplorationSession, task: ExplorationTask): void {
	const old = session.tasks.find(entry => entry.id === task.id);
	if (old && old.status !== task.status && !transitions[old.status].includes(task.status)) { throw new Error('invalidTaskTransition:' + old.status + ':' + task.status); }
	if (task.proposalId && !session.proposals.some(entry => entry.id === task.proposalId)) { throw new Error('unknownProposal'); }
	if (session.workflow === 'project') {
		const proposal = session.proposals.find(proposal => proposal.id === (task.proposalId ?? old?.proposalId));
		if (proposal) { if (task.status === 'cancelled') { proposal.excludedByPlan = task.id; } else { delete proposal.excludedByPlan; } }
	}
	if (old) { Object.assign(old, task); } else { if (session.tasks.length >= 100) { throw new Error('taskLimit'); } session.tasks.push(task); }
}

/** One project-scoped domain service serves both workbench tools and the official MCP adapter. */
export async function executeDiagramExploration(snapshotDirectory: string, request: ExplorationRequest, signal?: AbortSignal, cleanPreview?: Pick<DiagramExplorationResult, 'semanticRevision' | 'indexRevision'> & { views: ModelView[] }, onLockWait?: () => void): Promise<DiagramExplorationResult> {
	if (Buffer.byteLength(JSON.stringify(request)) > 1024 * 1024) { throw new Error('explorationRequestLimit'); }
	if (!requestValidator(request) || request.checkpoint && (request.action !== 'tool' || !request.turnId) || request.budgetIncrease && (request.action !== 'budget' || request.budget)) { throw new Error('invalidExplorationRequest'); }
	const initial = await readExplorationSnapshot(snapshotDirectory), root = initial.state.sourceRoot;
	if (snapshotDirectory !== initial.directory || initial.directory !== await projectMetadataPath(root, 'imports', basename(initial.directory))) { throw new Error('snapshotOutsideProjectScope'); }
	// UI progress reads must neither contend with the MCP writer nor rewrite its session file.
	if (request.action === 'status') {
		if (!request.sessionId) { throw new Error('sessionRequired'); }
		const session = await readExplorationSession(root, request.sessionId);
		if (session.projectId !== initial.state.projectId) { throw new Error('sessionProjectMismatch'); }
		const staged = session.workflow === 'project' ? stageDiagramProject(architecture(initial), allProposals(session)) : { model: architecture(initial), blockers: [] };
		if (session.workflow === 'project') { scheduleMandatoryC4Diagrams(staged.model, session); }
		const toolActivity = session.calls.slice(-30).map(call => ({ id: call.id, tool: currentToolName(call.tool), turnId: call.turnId, state: call.diagnostics?.length && call.status === 'complete' ? 'failed' : call.status, ...(call.diagnostics?.length ? { diagnostics: savedReceiptDiagnostics(call) } : {}) }));
		const inspection = savedAuditProgress(session, staged.model);
		return { version: 2, sessionId: session.id, sourceRevision: initial.state.revision, indexRevision: initial.state.revision, semanticRevision: await diagramModelRevision(staged.model), capabilities: explorationCapabilities(initial.state), data: { ...sessionSummary(session, [...staged.blockers, ...mandatoryC4Blockers(session, staged.model)]), ...(inspection ? { auditProgress: inspection } : {}), toolActivity }, diagnostics: [] };
	}

	return explorationLock(root, async () => {
		signal?.throwIfAborted();
		const pointer = await active(root);
		if (!pointer) { throw new Error('projectNotImported'); }
		const snapshot = await readExplorationSnapshot(await projectMetadataPath(root, 'imports', pointer));
		let session: DiagramExplorationSession;
		if (request.action === 'open' && !request.sessionId) {
			session = { version: 2, id: randomUUID(), root, projectId: snapshot.state.projectId, model: request.model ?? 'user-selected', created: Date.now(), budget: budget(request.budget ?? defaultExplorationBudget), usage: { toolCalls: 0, readBytes: 0, modelTurns: [], inputTokens: null, outputTokens: null, turnsObservable: false }, evidence: [], queries: [], proposals: [], tasks: [{ id: 'overview', intent: 'Discover the main runtime responsibilities and integrations', status: 'queued', gaps: [] }], calls: [] };
		} else { if (!request.sessionId) { throw new Error('sessionRequired'); } session = await readExplorationSession(root, request.sessionId); }
		if (request.workflow === 'project' && session.workflow !== 'project') { session.workflow = 'project'; session.budget = budget(request.budget ?? defaultProjectDiagramExplorationBudget); session.created = Date.now(); }
		if (request.action === 'open' && request.featureWorkflow && session.workflow === 'project' && !session.plan && !session.proposals.length && !session.featureWorkflow) {
			session.featureWorkflow = true;
			session.tasks = [];
		}
		if (session.projectId !== snapshot.state.projectId) { throw new Error('sessionProjectMismatch'); }
		// Recover local publications through the existing shared journal, never re-invoke inference.
		if (session.publication?.status === 'publishing') {
			for (const operation of await operationHistory(root)) { if (operation.to === session.publication.destination && operation.status === 'reconciling') { await recoverReconciliation(root, operation.id); } }
			const applied = await active(root) === basename(session.publication.destination);
			session.publication.status = applied ? 'applied' : 'rolledBack';
			if (applied) { for (const task of session.tasks.filter(task => (session.publication!.proposalIds ?? [session.publication!.proposalId]).includes(task.proposalId ?? ''))) { task.status = 'applied'; } for (const proposal of allProposals(session).filter(entry => (session.publication!.proposalIds ?? [session.publication!.proposalId]).includes(entry.id))) { proposal.status = 'applied'; } }
		}
		for (const call of session.calls.filter(call => call.status === 'running')) { call.status = 'interrupted'; }
		if (request.model && request.model !== session.model) { session.runs ??= []; session.runs.push({ id: randomUUID(), model: request.model, started: Date.now() }); session.model = request.model; }
		const publishedModel = architecture(snapshot);
		const stageProject = createDiagramProjectStager(publishedModel);
		const generated = stageProject(session.workflow === 'project' ? session.proposals : []);
		const generatedRevision = await diagramModelRevision(generated.model);
		const state = await refreshExplorationAnalysis(await importCode(root, snapshot.state.projectId, { previous: snapshot.state, signal }), snapshot.state, signal);
		// A partial semantic index is declared, not upgraded into fabricated calls after a source change.
		state.analysis.syntaxOnly = snapshot.state.analysis.syntaxOnly ?? false;
		const queryState = { ...state, files: [...state.files] };
		for (const [index, file] of state.files.entries()) {
			if (file.revision || file.status === 'excluded' || !isDisclosableSource(file.file)) { continue; }
			try { const source = await sourceFile(root, file.file); if (!source.content.includes('\0')) { queryState.files[index] = { ...file, revision: contentHash(source.content) }; } } catch { /* Unavailable files remain explicitly unversioned. */ }
		}
		queryState.revision = contentHash(state.revision + indexScopeRevision(queryState));
		reopenAffectedTasks(queryState, session, generated.blockedProposalIds);
		if (session.audit && !isCompletedPublication(session) && (session.audit.sourceRevision !== queryState.revision || session.audit.draftRevision !== auditDraftRevision(generated.model) || generated.blockers.length || diagramProjectBlockers(session.plan, session.tasks, session.proposals).length)) { delete session.audit; }
		const stageRepairs = createDiagramProjectStager(generated.model);
		const corrected = session.audit?.proposals.length ? stageRepairs(session.audit.proposals) : generated;
		const model = corrected.model, semanticRevision = corrected === generated ? generatedRevision : await diagramModelRevision(model);
		if (session.workflow === 'project' && scheduleMandatoryC4Diagrams(model, session)) { delete session.audit; }
		if (featureStage(session).phase === 'audit') {
			const draftRevision = auditDraftRevision(model), revision = contentHash(queryState.revision + draftRevision);
			session.auditInspectionRevision = { revision, draftRevision };
			if (session.partialAudit && session.partialAudit.revision !== revision) { delete session.partialAudit; }
		}
		const stagingBlockers = corrected === generated ? generated.blockers : [...generated.blockers, ...corrected.blockers];
		for (const evidence of model.foundation.evidence ?? []) { if (!session.evidence.some(entry => entry.id === evidence.id)) { session.evidence.push(evidence); } }
		const capabilities = explorationCapabilities(state);
		const envelope = (data: object, diagnostics: object[] = []): DiagramExplorationResult => ({ version: 2, sessionId: session.id, sourceRevision: state.revision, indexRevision: queryState.revision, semanticRevision, capabilities, data, diagnostics });
		const summary = () => {
			const revisions = new Map(queryState.files.filter(file => file.status !== 'excluded').map(file => [file.file, file.revision]));
			const staleEvidence = new Set((model.foundation.evidence ?? []).filter(evidence => revisions.get(evidence.file) !== evidence.revision).map(evidence => evidence.id));
			const affected = new Set(model.foundation.assertions.filter(assertion => assertion.evidenceIds?.some(id => staleEvidence.has(id))).map(assertion => assertion.subject.id));
			for (const occurrence of model.foundation.occurrences) { if (occurrence.evidenceIds?.some(id => staleEvidence.has(id))) { affected.add(occurrence.id); } }
			for (const scenario of model.foundation.interactions) { if (scenario.description?.evidenceIds.some(id => staleEvidence.has(id)) || scenario.occurrenceIds.some(id => affected.has(id))) { affected.add(scenario.id); } }
			const invalidation = { evidenceIds: [...staleEvidence], objectIds: [...affected], viewIds: model.views.filter(view => view.nodes.some(node => affected.has(node.elementId)) || view.relationIds.some(id => affected.has(id)) || affected.has(view.interactionId ?? '')).map(view => view.id), queryIds: session.queries.filter(query => query.revision !== indexScopeRevision(queryState, query.filePrefix)).map(query => query.id) };
			const inspection = savedAuditProgress(session, model);
			return { ...sessionSummary(session, [...stagingBlockers, ...mandatoryC4Blockers(session, model)]), ...(inspection ? { auditProgress: inspection } : {}), invalidation, sourceChanged: state.revision !== snapshot.state.revision };
		};
		if (request.action === 'budget') {
			if (request.budgetIncrease) { extendBudget(session, request.budgetIncrease, Date.now()); }
			else if (request.budget) { session.budget = budget(request.budget); session.created = Date.now(); }
			else { throw new Error('budgetRequired'); }
			await save(session); return envelope(summary());
		}
		if (request.action === 'open') { await save(session); return envelope(summary()); }
		if (request.action === 'review' || request.action === 'publishAll') {
			if (session.workflow !== 'project') { throw new Error('projectWorkflowRequired'); }
			if (request.action === 'publishAll' && isCompletedPublication(session) && session.publication!.proposalId === request.reviewId) { return envelope({ applied: true, snapshot: snapshot.directory }); }
			const proposals = allProposals(session), drafts = projectDrafts(proposals);
			const blockers = [...stagingBlockers, ...projectBlockers(session), ...mandatoryC4Blockers(session, model)];
			if (!drafts.length) { blockers.push('noDiagramDrafts'); }
			for (const draft of drafts) { try { await verifyProposal(queryState, session, draft); } catch (error) { blockers.push(error instanceof Error ? error.message : String(error)); } }
			const catalogEvidence = [...new Set(session.featureCatalog?.features.flatMap(feature => feature.evidenceIds) ?? [])];
			const auditEvidence = [...new Set(session.audit?.report.findings.flatMap(finding => finding.evidenceIds) ?? [])];
			try { await verifyKnownEvidence(queryState, session, catalogEvidence); } catch (error) { blockers.push('featureCatalogEvidence:' + (error instanceof Error ? error.message : 'invalidEvidence')); }
			try { await verifyKnownEvidence(queryState, session, auditEvidence); } catch (error) { blockers.push('diagramAuditEvidence:' + (error instanceof Error ? error.message : 'invalidEvidence')); }
			if (state.analysis.semanticInvalidated) { blockers.push('semanticIndexRefreshRequired'); }
			const changedViewIds = new Set(drafts.flatMap(draft => draft.patch.filter(patch => patch.collection === 'views').map(patch => patch.id)));
			const qualityByView = new Map<string, DiagramQualityDiagnostic[]>();
			for (const view of model.views) {
				if (!changedViewIds.has(view.id)) { continue; }
				const quality = inspectDiagramQuality(model, view);
				qualityByView.set(view.id, quality);
				if (quality.some(diagnostic => diagnostic.severity === 'error')) { blockers.push('diagramGeometryInvalid:' + view.id); }
			}
			const featureState = featureSessionSummary(session);
			const proposal = diagramProjectProposal(await diagramModelRevision(publishedModel), session.plan, session.tasks, proposals, blockers, session.audit ? { ...featureState, auditSourceRevision: session.audit.sourceRevision, auditDraftRevision: session.audit.draftRevision } : featureState);
			proposal.readEvidenceIds = [...new Set([...proposal.readEvidenceIds, ...auditEvidence])];
			if (request.action === 'review') {
				const preview = await previewDiagramProposal(queryState, model, session, proposal, {}, qualityByView);
				return envelope({ ...preview, ...featureState, reviewId: proposal.id, plan: session.plan, tasks: session.tasks, proposal: { id: proposal.id, status: proposal.status, diagnostics: proposal.diagnostics, views: preview.views.map(entry => entry.view) } });
			}
			if (!request.reviewId || request.reviewId !== proposal.id) { throw new Error('projectReviewChanged'); }
			if (blockers.length) { throw new Error('projectNotReady:' + blockers.join(' · ')); }
			await assertNoInterruptedOperation(root);
			const destination = join(await managed(root), randomUUID());
			session.publication = { proposalId: proposal.id, proposalIds: drafts.map(draft => draft.id), destination, status: 'publishing' }; await save(session);
			await applyReconciliation(snapshot, destination, 'model', [], async () => {
				await verifyKnownEvidence(queryState, session, catalogEvidence);
				await verifyKnownEvidence(queryState, session, auditEvidence);
				for (const draft of drafts) { await verifyProposal(queryState, session, draft); }
				await writeSnapshot(destination, state, model, undefined, snapshot, signal, true);
			}, signal);
			for (const draft of drafts) { draft.status = 'applied'; }
			for (const task of session.tasks.filter(task => task.status === 'ready')) { task.status = 'applied'; }
			session.publication.status = 'applied'; await save(session);
			return envelope({ applied: true, snapshot: destination });
		}
		if (request.action === 'publish') {
			if (session.workflow === 'project') { throw new Error('projectReviewRequired'); }
			const proposal = session.proposals.find(entry => entry.id === request.proposalId);
			if (!proposal) { throw new Error('unknownProposal'); }
			if (proposal.supersededBy) { throw new Error('proposalSuperseded:' + proposal.supersededBy); }
			if (proposal.status === 'applied') { await save(session); return envelope({ applied: true, snapshot: snapshot.directory, proposalId: proposal.id }); }
			await assertNoInterruptedOperation(root); await verifyProposal(queryState, session, proposal);
			if (state.analysis.semanticInvalidated) { throw new Error('semanticIndexRefreshRequired'); }
			const candidate = applyDiagramProposal(model, proposal);
			if (candidate.views.filter(view => proposal.patch.some(patch => patch.collection === 'views' && patch.id === view.id)).some(view => inspectDiagramQuality(candidate, view).some(diagnostic => diagnostic.severity === 'error'))) { throw new Error('diagramGeometryInvalid'); }
			const destination = join(await managed(root), randomUUID());
			session.publication = { proposalId: proposal.id, destination, status: 'publishing' }; await save(session);
			await applyReconciliation(snapshot, destination, 'model', [], async () => {
				await verifyProposal(queryState, session, proposal);
				await writeSnapshot(destination, state, candidate, undefined, snapshot, signal, true);
			}, signal);
			proposal.status = 'applied'; session.publication.status = 'applied';
			for (const task of session.tasks.filter(task => task.proposalId === proposal.id)) { task.status = 'applied'; }
			await save(session); return envelope({ applied: true, snapshot: destination, proposalId: proposal.id });
		}
		const tool = currentToolName(request.tool ?? '');
		let args = request.arguments ?? {};
		const scope = request.checkpoint, currentStage = featureStage(session);
		const auditing = currentStage.phase === 'audit' || currentStage.phase === 'repair';
		if (!scope && (tool.startsWith('specsplice_audit_') || auditing && !diagramToolDefinitions.find(definition => definition.name === tool)?.readOnly)) { return envelope(currentStage, [{ code: 'diagramAuditCheckpointRequired', recoverable: false }]); }
		if (scope) {
			if (!session.featureWorkflow || !sameDiagramCheckpoint(currentStage, scope)) { return envelope(currentStage, [{ code: 'diagramCheckpointChanged', recoverable: false }]); }
			if (!checkpointToolAllowed(scope, tool) || tool === 'specsplice_task_update' && (args as { id?: string }).id !== scope.nextTaskId) { return envelope(currentStage, [{ code: 'toolOutsideDiagramCheckpoint', recoverable: true }]); }
			if (auditing && (stagingBlockers.length || diagramProjectBlockers(session.plan, session.tasks, session.proposals).length || state.analysis.semanticInvalidated)) { return envelope(currentStage, [{ code: 'diagramAuditDraftsNotReady', recoverable: true }]); }
			const checkpointCalls = session.usage.toolCalls - scope.toolCalls, checkpointBytes = session.usage.readBytes - scope.readBytes;
			if (checkpointCalls < 0 || checkpointBytes < 0 || !auditing && (checkpointCalls >= 40 || checkpointBytes >= 512 * 1024)) { return envelope(currentStage, [{ code: 'diagramCheckpointBudgetExhausted', recoverable: false }]); }
		}
		// The MCP adapter previews and advances in separate durable operations. Resolve the
		// final update under the lock so it cannot clear newer gaps or accept a stale preview.
		if (cleanPreview) {
			const { id, proposalId } = args as Partial<ExplorationTask>;
			const task = session.tasks.find(entry => entry.id === id);
			if (tool !== 'specsplice_task_update' || scope?.phase !== 'diagrams' || !task || task.id !== scope.nextTaskId || task.status !== 'running' || task.proposalId !== proposalId || task.previewedProposalId !== proposalId || task.gaps.length) {
				return envelope({ taskId: id, proposalId, gaps: task?.gaps.slice(0, 3).map(gap => gap.slice(0, 240)) ?? [] }, [{ code: 'diagramTaskNeedsReview', recoverable: true, action: 'Inspect the saved task and resolve its gaps before marking it ready.' }]);
			}
			const staged = stageTaskModel(stageProject, session);
			// Semantic revisions deliberately exclude manual layout. Confirm the exact views the preview checked.
			const changedView = cleanPreview.views.some(view => canonicalJson(staged.views.find(current => current.id === view.id) ?? null) !== canonicalJson(view));
			if (changedView || cleanPreview.indexRevision !== queryState.revision || cleanPreview.semanticRevision !== await diagramModelRevision(staged)) {
				return envelope({ taskId: id, proposalId }, [{ code: 'diagramPreviewChanged', recoverable: true, action: 'Inspect the active task and preview its current draft again.' }]);
			}
			args = { id, proposalId, status: 'ready', intent: task.intent, gaps: task.gaps };
		}
		const callId = request.callId ?? randomUUID(), fingerprint = contentHash(canonicalJson({ tool, args }));
		const previousCall = session.calls.find(call => call.id === callId);
		if (previousCall) {
			const sameInput = previousCall.fingerprint === fingerprint || currentToolName(previousCall.tool) === tool && previousCall.fingerprint === contentHash(canonicalJson({ tool: previousCall.tool, args }));
			return envelope({}, [{ code: sameInput ? 'callAlreadyRecorded' : 'callIdConflict', recoverable: false, action: 'Inspect the saved local receipt and proposal before retrying this operation.' }]);
		}
		if (request.turnId && !session.usage.modelTurns.includes(request.turnId)) {
			if (session.usage.modelTurns.length >= session.budget.maxModelTurns) { return envelope({}, [{ code: 'modelTurnBudgetExhausted', recoverable: true }]); }
			session.usage.modelTurns.push(request.turnId); session.usage.turnsObservable = true;
		}
		if (session.usage.toolCalls >= session.budget.maxToolCalls || session.usage.readBytes >= session.budget.maxReadBytes || Date.now() - session.created >= session.budget.maxDurationMs) { return envelope({}, [{ code: 'sessionBudgetExhausted', recoverable: true }]); }
		const checkpoint = { evidence: [...session.evidence], queries: [...session.queries], proposals: session.proposals.map(proposal => ({ ...proposal })), tasks: structuredClone(session.tasks), plan: session.plan, featureCatalog: session.featureCatalog, featurePlans: session.featurePlans?.slice(), catalogNeedsRefresh: session.catalogNeedsRefresh, audit: session.audit, partialAudit: session.partialAudit };
		const auditRevision = scope?.phase === 'audit' ? session.auditInspectionRevision!.revision : undefined;
		const call: ToolReceipt = { id: callId, fingerprint, tool, turnId: request.turnId, ...(scope ? { checkpoint: scope } : {}), status: 'running', inputBytes: Buffer.byteLength(JSON.stringify(args)), outputBytes: 0 }, started = Date.now();
		session.calls.push(call); session.usage.toolCalls++; await save(session);
		const previousBytes = session.usage.readBytes;
		const recordOutput = (result: DiagramExplorationResult) => {
			call.outputBytes = Buffer.byteLength(JSON.stringify(result));
			// A diagnostic receipt can exceed the last remaining byte. Preserve ordinary
			// accounting, but never emit a counter that cannot be represented exactly.
			session.usage.readBytes = Math.min(maximumSafeDiagramExplorationBudget.maxReadBytes, previousBytes + call.outputBytes);
			call.diagnostics = result.diagnostics.map(diagnostic => String((diagnostic as { code?: unknown }).code ?? 'toolFailure'));
			if (call.diagnostics.length) { call.diagnosticDetails = receiptDiagnosticDetails(result.diagnostics); }
			call.durationMs = Date.now() - started;
			return serializeSession(session);
		};
		let result: DiagramExplorationResult;
		let content: string;
		try {
			const diagnostics = argumentDiagnostics(tool, args);
			const auditCoverage = auditRevision && (tool === 'specsplice_audit_submit' || tool === 'specsplice_audit_inventory') ? auditProgress(session, auditRevision) : undefined;
			if (!diagnostics.length && tool === 'specsplice_audit_submit' && (args as AuditSubmitRequest).complete !== false && auditCoverage && (auditCoverage.remainingViewIds.length || !auditCoverage.sourceInspected || !auditCoverage.reuseInspected)) { throw new Error('diagramAuditInspectionIncomplete'); }
			const beforeId = session.workflow === 'project' ? tool === 'specsplice_model_propose' ? (args as DiagramProposalRequest).supersedes : tool === 'specsplice_view_preview' ? (args as { proposalId: string }).proposalId : undefined : undefined;
			const taskModel = session.featureWorkflow && !auditing ? stageTaskModel(stageProject, session) : model;
			const toolModel = beforeId ? stageTaskModel(stageProject, session, beforeId) : taskModel;
			if (beforeId && tool === 'specsplice_model_propose' && (args as DiagramProposalRequest).baseSemanticRevision !== await diagramModelRevision(taskModel)) { throw new Error('staleSemanticRevision'); }
			let data = diagnostics.length ? {} : await dispatchTool(tool, args, queryState, toolModel, session, signal, !!scope);
			if (!diagnostics.length && session.workflow === 'project' && scheduleMandatoryC4Diagrams(stageProject(allProposals(session)).model, session)) { delete session.audit; }
			signal?.throwIfAborted();
			const inspection = auditRevision && !diagnostics.length ? auditReceipt(session, auditRevision, tool, args, data) : undefined;
			if (auditCoverage && tool === 'specsplice_audit_inventory' && !diagnostics.length) { data = { ...data, inspection: auditCoverage, ...(session.partialAudit && session.partialAudit.revision === auditRevision ? { partialReport: session.partialAudit.report } : {}) }; }
			const stage = scope && featureStage(session);
			if (scope && stage && !sameDiagramCheckpoint(stage, scope)) { data = { checkpointComplete: true, ...stage }; }
			result = structuredClone(envelope(data, diagnostics));
			if (session.workflow === 'project') { result.semanticRevision = await diagramModelRevision(auditing ? stageRepairs(session.audit?.proposals ?? []).model : stageTaskModel(stageProject, session)); }
			const bytes = Buffer.byteLength(JSON.stringify(result));
			const responseLimit = Math.min(maxDiagramToolResponseBytes, session.budget.maxReadBytes - session.usage.readBytes, scope && !auditing ? 512 * 1024 - (session.usage.readBytes - scope.readBytes) : Infinity);
			if (bytes > responseLimit) { throw new Error('responseByteBudgetExhausted'); }
			if (!diagnostics.length && tool === 'specsplice_project_inspect' && 'exploration' in result.data && request.turnId && (scope?.phase === 'planning' || scope?.phase === 'diagrams') && !(args as { cursor?: string }).cursor &&
				!session.calls.some(previous => previous.turnId === request.turnId && currentToolName(previous.tool) === tool && previous.status === 'complete' && !previous.diagnostics?.length)) {
				const excerpts = await reusableCheckpointEvidence(queryState, session, scope, request.turnId, responseLimit - bytes - Buffer.byteLength(',"reusableEvidence":'), signal);
				if (excerpts.length) { Object.assign((result.data as { exploration: object }).exploration, { reusableEvidence: excerpts }); }
			}
			const readEvidence = tool === 'specsplice_source_read' && !diagnostics.length && (data as { evidence?: EvidenceRecord }).evidence;
			if (readEvidence) {
				call.sourceRead = { id: readEvidence.id, symbolId: (args as { symbolId?: string }).symbolId };
			}
			if (inspection) { call.audit = inspection; }
			call.status = 'complete';
			content = recordOutput(result);
		} catch (error) {
			Object.assign(session, checkpoint);
			delete call.audit;
			delete call.sourceRead;
			call.status = signal?.aborted ? 'interrupted' : 'complete';
			const code = error instanceof Error ? error.message : 'toolFailure';
			const recovery = error instanceof ExplorationSourceRangeError
				? { range: error.range, action: 'Use these UTF-16 bounds, or omit start/end for an initial bounded read; then follow nextStart and requestedEnd.' }
				: error instanceof CheckpointProposalError ? { requirement: error.requirement, action: error.requirement }
				: { action: /^authoredScenario(?:Projection)?Conflict:/.test(code) ? 'Preserve the authored behavior and view binding. Report differences with the code as gaps.' : 'Correct this request or refresh evidence; accepted proposals are preserved.' };
			result = envelope({}, [{ code, recoverable: true, ...recovery }]);
			// A rejected call keeps its receipt and usage, without the tool's tentative changes.
			content = recordOutput(result);
		}
		await atomicText(await sessionPath(session.root, session.id), content);
		return result;
	}, signal, request.action === 'open' || request.action === 'tool' || request.action === 'review', onLockWait);
}

interface AuditSubmitRequest extends CodeDiagramAuditReport { complete?: boolean }

/** Checkpoint partial findings or seal the report to the exact source and draft set reviewed. */
async function submitAudit(state: CodeImport, model: SemanticModelV4, session: DiagramExplorationSession, { summary, findings, complete = true }: AuditSubmitRequest) {
	if (!summary.trim() || new Set(findings.map(finding => finding.id)).size !== findings.length || findings.some(finding => !finding.id.trim() || !finding.summary.trim() || !finding.recommendation.trim() || !finding.evidenceIds.length)) { throw new Error('invalidDiagramAudit'); }
	const draftRevision = auditDraftRevision(model), revision = contentHash(state.revision + draftRevision);
	const previous = session.partialAudit?.revision === revision ? session.partialAudit.report.findings : [];
	const report: CodeDiagramAuditReport = { summary, findings: [...new Map([...previous, ...findings].map(finding => [finding.id, finding])).values()] };
	if (report.findings.length > maxDiagramAuditFindings) { throw new Error('diagramAuditFindingLimit'); }
	const views = new Set(model.views.map(view => view.id));
	if (report.findings.some(finding => finding.viewIds.some(id => !views.has(id)))) { throw new Error('unknownAuditView'); }
	await verifyKnownEvidence(state, session, [...new Set(report.findings.flatMap(finding => finding.evidenceIds))]);
	if (!complete) {
		// Leave room for inventory and its paginated file list when the report is returned on resume.
		if (Buffer.byteLength(JSON.stringify(report)) > maxDiagramToolResponseBytes / 2) { throw new Error('partialDiagramAuditSizeLimit'); }
		session.partialAudit = { revision, report };
		return { partialReport: report, complete: false };
	}
	session.audit = { sourceRevision: state.revision, draftRevision, report, proposals: [] };
	delete session.partialAudit;
	return { auditReport: report };
}

interface AuditRepairRequest {
	findingId: string;
	resolution: string;
	proposals: (Omit<DiagramProposalRequest, 'readObjectIds'> & { readObjectIds?: string[] })[];
}

/** Apply one finding's entire correction to the staged model, or retain the original drafts. */
async function repairAudit(state: CodeImport, model: SemanticModelV4, session: DiagramExplorationSession, input: AuditRepairRequest) {
	const audit = session.audit;
	if (!audit || input.findingId !== featureStage(session).nextFindingId) { throw new Error('diagramAuditFindingNotActive'); }
	if (!input.resolution.trim() || !input.proposals.length) { throw new Error('diagramAuditCorrectionRequired'); }
	const baseRevision = await diagramModelRevision(model);
	const usedIds = new Set(allProposals(session).map(proposal => proposal.id));
	const finding = audit.report.findings.find(finding => finding.id === input.findingId)!;
	const proposals: DiagramProposal[] = [];
	let candidate = model;
	for (const request of input.proposals) {
		if (request.baseSemanticRevision !== baseRevision) { throw new Error('staleSemanticRevision'); }
		if (usedIds.has(request.proposalId)) { throw new Error('proposalIdContentConflict'); }
		usedIds.add(request.proposalId);
		const proposal = await proposeDiagramModel(candidate, { ...request, baseSemanticRevision: await diagramModelRevision(candidate), readObjectIds: request.readObjectIds ?? [], readEvidenceIds: [...new Set([...request.readEvidenceIds, ...finding.evidenceIds])] }, session.evidence, undefined, undefined, session.model);
		if (proposal.status !== 'ready') { throw new Error('diagramAuditCorrectionInvalid:' + proposal.diagnostics.filter(diagnostic => diagnostic.severity === 'error').slice(0, 5).map(diagnostic => [diagnostic.path, ...diagnostic.args].join(':')).join(' · ')); }
		await verifyProposal(state, session, proposal);
		candidate = applyDiagramProposal(candidate, proposal);
		proposals.push(proposal);
	}
	if (auditCorrectionContent(candidate) === auditCorrectionContent(model)) { throw new Error('diagramAuditCorrectionRequired'); }
	if (getMandatoryC4Coverage(candidate).length) { throw new Error('mandatoryC4AuditRepairIncomplete'); }
	const patches = proposals.flatMap(proposal => proposal.patch);
	const addsMissingView = finding.category === 'missing' && patches.some(patch => patch.collection === 'views' && patch.before === null && patch.value);
	if (finding.viewIds.length && !addsMissingView && !auditTouchesViews(model, candidate, finding.viewIds)) { throw new Error('diagramAuditCorrectionUnrelated'); }
	for (const view of candidate.views) {
		if (inspectDiagramQuality(candidate, view).some(diagnostic => diagnostic.severity === 'error')) { throw new Error('diagramGeometryInvalid:' + view.id); }
	}
	const report = { ...audit.report, findings: audit.report.findings.map(entry => entry === finding ? { ...entry, resolution: input.resolution.trim() } : entry) };
	session.audit = { ...audit, report, proposals: [...audit.proposals, ...proposals] };
	return { findingId: finding.id, proposalIds: proposals.map(proposal => proposal.id) };
}

interface DiagramModelQuery {
	collection: string;
	id?: string;
	relatedTo?: string;
	match?: DiagramElementLookup;
	cursor?: string;
	limit?: number;
}

/** Single and batched lookups share the same scope, evidence checks and page format. */
async function queryDiagramModel(state: CodeImport, model: SemanticModelV4, session: DiagramExplorationSession, input: DiagramModelQuery, defaultLimit?: number) {
	if (input.match) {
		await verifyKnownEvidence(state, session, input.match.evidenceIds ?? []);
		const result = lookupDiagramElements(model, input.match, session.evidence);
		return input.limit === undefined ? result : { ...result, candidates: result.candidates.slice(0, input.limit) };
	}
	const all: { id: string }[] = input.collection === 'elements' ? model.semantics.elements : input.collection === 'relations' ? model.semantics.relations : input.collection === 'views' ? model.views : input.collection === 'scenarios' ? model.foundation.interactions : input.collection === 'ownership' ? model.foundation.ownership : input.collection === 'memberships' ? model.foundation.memberships : input.collection === 'assertions' ? model.foundation.assertions : input.collection === 'evidence' ? session.evidence : input.collection === 'tasks' ? session.tasks : session.proposals.map(entry => ({ id: entry.id, status: entry.status, aliases: entry.aliases, supersededBy: entry.supersededBy ?? null, excludedByPlan: entry.excludedByPlan ?? null, discardedReason: entry.discardedReason ?? null, diagnostics: entry.diagnostics }));
	const items = all.filter(entry => (!input.id || entry.id === input.id) && (!input.relatedTo || JSON.stringify(entry).includes(JSON.stringify(input.relatedTo))));
	return explorationPage(items, contentHash(canonicalJson(all)), { collection: input.collection, id: input.id ?? null, relatedTo: input.relatedTo ?? null }, input.cursor, input.limit ?? defaultLimit);
}

async function dispatchTool(tool: string, value: object, state: CodeImport, model: SemanticModelV4, session: DiagramExplorationSession, signal?: AbortSignal, bounded = false): Promise<object> {
	if (tool === 'specsplice_audit_inventory') {
		const exclusions = session.tasks.filter(task => task.status === 'cancelled').map(({ id, intent, gaps }) => ({ id, intent, gaps }));
		return { ...auditInventory(state, model, value), exclusions, planGaps: session.featurePlans?.filter(plan => plan.gaps.length) ?? [] };
	}
	if (tool === 'specsplice_audit_diagram') { return auditDiagram(model, value as Parameters<typeof auditDiagram>[1]); }
	if (tool === 'specsplice_audit_reuse') { return auditReuse(model, value); }
	if (tool === 'specsplice_audit_submit') { return submitAudit(state, model, session, value as AuditSubmitRequest); }
	if (tool === 'specsplice_audit_report') { return { auditReport: session.audit?.report, nextFindingId: featureStage(session).nextFindingId }; }
	if (tool === 'specsplice_audit_repair') { return repairAudit(state, model, session, value as AuditRepairRequest); }
	if (tool === 'specsplice_project_inspect') {
		const input = value as { cursor?: string; limit?: number }, files = state.files.map(file => ({ path: file.file, revision: file.status === 'excluded' ? null : file.revision ?? null, language: file.language ?? 'text', role: sourceRole(file.file), status: file.status, symbols: file.declarations.length, exclusions: file.diagnostics.map(item => item.code) }));
		const entrypoints = files.filter(file => file.status !== 'excluded' && file.role === 'runtime' && /(^|\/)(main|index|app|server|cli|__main__)([.\/]|$)/i.test(file.path)).slice(0, 20).map(file => ({ file: file.path, revision: file.revision, classification: 'candidate' }));
		const directoryCounts = new Map<string, number>(), includedDirectories = new Set<string>();
		for (const file of files) {
			const separator = file.path.indexOf('/');
			const directory = separator < 0 ? '.' : file.path.slice(0, separator);
			directoryCounts.set(directory, (directoryCounts.get(directory) ?? 0) + 1);
			if (file.status !== 'excluded') { includedDirectories.add(directory); }
		}
		const map = [...includedDirectories].map(directory => ({ directory, files: directoryCounts.get(directory)! })).sort((a, b) => b.files - a.files).slice(0, 20);
		const exploredFiles = new Set(session.evidence.map(entry => entry.file));
		const c4Gaps = getMandatoryC4Coverage(model);
		const resume = sessionSummary(session, mandatoryC4Blockers(session, model));
		const viewKind = bounded && resume.nextTaskId ? session.plan?.items.find(item => item.id === resume.nextTaskId)?.viewKind : undefined;
		const commandExample = viewKind && diagramViewCommandExamples[viewKind];
		const exploration = bounded ? checkpointInspection(session, resume, model) : { ...featureSessionSummary(session), plan: resume.plan, tasks: resume.tasks, blockers: resume.batch?.blockers ?? [], budgetStatus: resume.budgetStatus, drafts: resume.proposals.map(proposal => ({ ...proposal, views: proposal.views.map(view => { const value = view as ModelView; return { id: value.id, name: value.name, kind: value.kind, featureId: value.featureId }; }) })) };
		return { exploration, projectId: state.projectId, proposalGuide: { example: diagramProposalExample, commandKinds: [...commandValidators.keys()], ...(commandExample ? { commandExample } : {}) }, viewCapabilities: { catalog: diagramViewCatalog, behavior: ['sequence', 'activity'], descriptiveStates: 'unsupported', viewsPerProposal: 1 }, entrypoints, map, files: explorationPage(files, state.revision, {}, input.cursor, input.limit ?? (bounded ? 15 : undefined)), coverage: { mandatoryC4: { gaps: c4Gaps, complete: !c4Gaps.length }, inventory: { total: files.length, excluded: files.filter(file => file.status === 'excluded').length }, analyzer: explorationCapabilities(state), understanding: { exploredEvidence: session.evidence.length, unexploredFiles: files.filter(file => !exploredFiles.has(file.path)).length, complete: false } }, views: explorationPage(model.views.map(({ id, name, kind, featureId }) => ({ id, name, kind, ...(featureId ? { featureId } : {}) })), contentHash(canonicalJson(model.views)), { collection: 'views', id: null, relatedTo: null }, undefined, 20), budget: session.budget, usage: session.usage };
	}
	if (tool === 'specsplice_source_search') {
		const result = await searchExplorationSource(state, value as Parameters<typeof searchExplorationSource>[1], signal);
		for (const hit of result.page.items) { if (!session.evidence.some(entry => entry.id === hit.evidence.id)) { session.evidence.push(hit.evidence); } }
		if (!session.queries.some(entry => entry.id === result.query.id)) { session.queries.push(result.query); }
		return result;
	}
	if (tool === 'specsplice_source_read') {
		const result = await readExplorationSource(state, value as Parameters<typeof readExplorationSource>[1]);
		if (!session.evidence.some(entry => entry.id === result.evidence.id)) { session.evidence.push(result.evidence); } return result;
	}
	if (tool === 'specsplice_code_references') {
		const input = value as { symbolId: string; direction: 'incoming' | 'outgoing'; cursor?: string; limit?: number };
		if (!state.semantic || state.analysis.semanticInvalidated) { return { availability: 'unsupported', reason: 'resolvedReferencesUnavailable', calls: 'unsupported' }; }
		if (!state.files.some(file => state.semantic!.indexedFiles.includes(file.file) && (file.moduleId === input.symbolId || file.declarations.some(declaration => declaration.id === input.symbolId)))) { return { availability: 'unavailable', reason: 'symbolNotIndexed', calls: 'unsupported' }; }
		const record = (source: { file: string; revision: string; start: number; end: number }, provider: number, factId: string): EvidenceRecord => ({ id: 'evidence:' + contentHash(canonicalJson({ source, provider, factId })), file: source.file, revision: source.revision, start: source.start, end: source.end, encoding: 'utf-16', producer: state.semantic!.providers[provider].name, producerVersion: state.semantic!.providers[provider].version, nature: 'reference', factIds: [factId] });
		const edges = state.semantic.dependencies.filter(edge => input.direction === 'incoming' ? edge.to === input.symbolId : edge.from === input.symbolId).flatMap(edge => edge.references.map(reference => ({ id: edge.id, from: edge.from, to: edge.to, source: record(reference.source, reference.provider, edge.id), target: record(reference.target, reference.provider, edge.id) })));
		const page = explorationPage(edges, state.revision, { symbolId: input.symbolId, direction: input.direction }, input.cursor, input.limit);
		for (const edge of page.items) { for (const evidence of [edge.source, edge.target]) { if (!session.evidence.some(entry => entry.id === evidence.id)) { session.evidence.push(evidence); } } }
		const query: IndexQuery = { id: 'query:' + contentHash(state.revision + input.symbolId + input.direction), revision: indexScopeRevision(state), filePrefix: '', fingerprint: contentHash(input.symbolId + input.direction) };
		if (!session.queries.some(entry => entry.id === query.id)) { session.queries.push(query); }
		return { availability: 'partial', kind: 'references', calls: 'unsupported', query, coverage: { indexedFiles: state.semantic.indexedFiles.length, totalFiles: state.files.length }, page };
	}
	if (tool === 'specsplice_model_query') { return queryDiagramModel(state, model, session, value as DiagramModelQuery); }
	if (tool === 'specsplice_model_query_batch') {
		const { queries } = value as { queries: DiagramModelQuery[] };
		if (!queries.length) { throw new Error('modelQueryBatchEmpty'); }
		const results = [];
		for (const query of queries) {
			signal?.throwIfAborted();
			results.push(await queryDiagramModel(state, model, session, query, 8));
		}
		return { results };
	}
	if (tool === 'specsplice_model_propose') {
		if (session.workflow === 'project' && !session.plan) { throw new Error('diagramPlanRequired'); }
		const { taskId, ...input } = value as DiagramProposalRequest & { taskId?: string };
		const fingerprint = contentHash(canonicalJson(value)), old = session.proposals.find(entry => entry.id === input.proposalId);
		if (old) { if (old.fingerprint !== fingerprint) { throw new Error('proposalIdContentConflict'); } return { proposalId: old.id, status: old.status, aliases: old.aliases, diagnostics: old.diagnostics }; }
		const task = session.featureWorkflow ? session.tasks.find(task => task.id === taskId) : undefined;
		if (session.featureWorkflow && (!task || task.id !== featureStage(session).nextTaskId || task.status !== 'running')) { throw new Error('diagramTaskNotActive:' + (featureStage(session).nextTaskId ?? 'none')); }
		const currentProposal = task && session.proposals.find(proposal => proposal.id === task.proposalId);
		if (task && (input.supersedes || currentProposal && currentProposal.status !== 'applied') && (!currentProposal || input.supersedes !== currentProposal.id)) { throw new Error('taskProposalReplacementMismatch'); }
		if (session.proposals.length >= 100) { throw new Error('proposalLimit'); }
		const probe: DiagramProposal = { version: 2, id: input.proposalId, fingerprint, baseSemanticRevision: input.baseSemanticRevision, aliases: {}, readSet: [], readEvidenceIds: input.readEvidenceIds, queryIds: input.queryIds, patch: [], status: 'ready', diagnostics: [] };
		await verifyProposal(state, session, probe);
		const reserved = input.supersedes ? session.proposals.find(entry => entry.id === input.supersedes) : undefined;
		if (input.supersedes && (!reserved || reserved.supersededBy || reserved.status === 'applied' || reserved.discardedReason)) { throw new Error('supersededProposalUnavailable'); }
		const proposal = await proposeDiagramModel(model, session.workflow === 'project' && input.supersedes ? { ...input, baseSemanticRevision: await diagramModelRevision(model) } : input, session.evidence, undefined, reserved, session.model);
		if (task) {
			validateFeatureProposal(model, session.featureCatalog!, session.plan!.items.find(item => item.id === taskId)!, proposal, proposal.status === 'ready' ? applyDiagramProposal(model, proposal) : model);
			task.proposalId = proposal.id;
			delete task.previewedProposalId;
		}
		proposal.fingerprint = fingerprint;
		await verifyProposal(state, session, proposal); session.proposals.push(proposal);
		if (reserved) { reserved.supersededBy = proposal.id; }
		return { proposalId: proposal.id, status: proposal.status, aliases: proposal.aliases, diagnostics: proposal.diagnostics, diff: proposal.patch.map(patch => ({ collection: patch.collection, id: patch.id, change: patch.value === null ? 'remove' : patch.before === null ? 'add' : 'update', value: patch.value })) };
	}
	if (tool === 'specsplice_view_preview') {
		const input = value as { proposalId: string; cursor?: string; limit?: number }, proposal = session.proposals.find(entry => entry.id === input.proposalId);
		if (!proposal) { throw new Error('unknownProposal'); }
		const activeTask = session.featureWorkflow ? session.tasks.find(task => task.id === featureStage(session).nextTaskId) : undefined;
		const activeItem = session.plan?.items.find(item => item.id === activeTask?.id);
		const unrelated = activeTask && activeItem?.requiredC4 && activeTask.proposalId !== proposal.id ? { checkpoint: { countsForActiveTask: false, ...checkpointRequiredAction(activeTask, session.proposals.find(entry => entry.id === activeTask.proposalId)) } } : {};
		if (proposal.status === 'invalid') { return { proposalId: proposal.id, status: 'invalid', aliases: proposal.aliases, diagnostics: proposal.diagnostics, diff: explorationPage(proposal.patch.map(patch => ({ collection: patch.collection, id: patch.id, before: patch.before === null ? null : JSON.parse(patch.before), after: patch.value })), proposal.fingerprint, { proposalId: proposal.id }, input.cursor, input.limit ?? 12), ...unrelated }; }
		await verifyProposal(state, session, proposal);
		const candidate = proposal.status === 'applied' ? model : applyDiagramProposal(model, proposal);
		const preview = await previewDiagramProposal(state, candidate, session, proposal, input);
		const task = activeTask?.status === 'running' && activeTask.proposalId === proposal.id ? activeTask : undefined;
		if (task && preview.views.length && preview.views.every(view => view.readiness.reviewable && !view.quality.some(diagnostic => diagnostic.severity === 'error'))) { task.previewedProposalId = proposal.id; }
		return { ...preview, ...unrelated };
	}
	if (tool === 'specsplice_feature_catalog') { return (await saveFeatureCatalog(state, model, session, (value as { features: DiagramFeature[] }).features))!; }
	if (tool === 'specsplice_diagram_plan') {
		if (session.featureWorkflow) {
			saveFeaturePlan(session, value as Parameters<typeof saveFeaturePlan>[1]);
			return { ...featureSessionSummary(session), plan: session.plan, tasks: session.tasks };
		}
		const plan = validateDiagramPlan((value as { items: DiagramPlanItem[] }).items);
		session.plan = plan;
		session.tasks = plan.items.map(item => ({ id: item.id, intent: item.intent, status: 'queued' as const, gaps: [], ...session.tasks.find(task => task.id === item.id) }));
		return { plan, tasks: session.tasks };
	}
	if (tool === 'specsplice_proposal_discard') {
		const input = value as { proposalId: string; reason: string };
		const proposal = session.proposals.find(entry => entry.id === input.proposalId);
		if (!proposal || proposal.status !== 'invalid' || proposal.supersededBy || proposal.excludedByPlan || session.tasks.some(task => task.proposalId === proposal.id && task.status !== 'cancelled')) { throw new Error('proposalCannotBeDiscarded'); }
		if (!input.reason.trim()) { throw new Error('discardReasonRequired'); }
		proposal.discardedReason = input.reason.trim();
		return { proposalId: proposal.id, discarded: true, reason: proposal.discardedReason };
	}
	if (tool === 'specsplice_task_update') {
		const task = value as ExplorationTask;
		if (session.workflow === 'project') {
			if (!session.plan?.items.some(item => item.id === task.id)) { throw new Error('unknownPlannedDiagram'); }
			const item = session.plan.items.find(item => item.id === task.id)!;
			if (item.requiredC4 && task.status === 'cancelled') { throw new Error('mandatoryC4DiagramCannotBeCancelled'); }
			if (session.featureWorkflow) { verifyTaskProgress(session, task, item); }
			if (['running', 'ready'].includes(task.status) && [...item.dependsOn, ...(item.parentId ? [item.parentId] : [])].some(id => !session.tasks.some(task => task.id === id && ['ready', 'applied'].includes(task.status)))) { throw new Error('plannedDependencyNotReady'); }
			if (task.status === 'ready') {
				const proposal = projectDrafts(session.proposals).find(entry => entry.id === task.proposalId);
				if (!proposal || proposal.status !== 'ready' || !proposal.patch.some(patch => patch.collection === 'views' && (patch.value as { kind?: string; name?: string } | null)?.kind === item.viewKind && (patch.value as { name?: string }).name === item.name)) {
					if (item.requiredC4) { throw new CheckpointProposalError('plannedProposalNotReady', 'Prepare a ready proposal linked to this task with the planned view name and kind. Reuse the canonical view ID, not another task’s proposal.'); }
					throw new Error('plannedProposalNotReady');
				}
				if (item.requiredC4 && !session.featureWorkflow) { validateFeatureProposal(model, session.featureCatalog ?? { revision: '', features: [] }, item, proposal); }
				if (session.featureWorkflow) {
					await verifyProposal(state, session, proposal);
					try { validateFeatureProposal(model, session.featureCatalog!, item, proposal); }
					catch (error) {
						if (error instanceof Error && (item.viewKind === 'c4Container' || item.viewKind === 'c4Component')) { throw new CheckpointProposalError(error.message, `Repair this task’s linked proposal with a fresh proposalId and supersedes ${proposal.id}. Preserve canonical IDs and correct the C4 subject, ownership and coverage before previewing.`); }
						throw error;
					}
					const features = session.featureCatalog!.features;
					const feature = features.find(feature => feature.id === item.featureId);
					if (feature && !feature.elementId) {
						const view = proposal.patch.find(patch => patch.collection === 'views' && patch.value)!.value as ModelView;
						session.featureCatalog = diagramFeatureCatalog(features.map(entry => entry === feature ? { ...entry, elementId: view.featureId! } : entry));
					}
				}
			}
			if (task.status === 'cancelled' && !task.gaps.length) { throw new Error('diagramExclusionReasonRequired'); }
		}
		updateTask(session, task); return { ...featureSessionSummary(session), tasks: session.tasks }; }
	throw new Error('unsupportedTool');
}

/** Produce complete local review artifacts independently of publication. */
async function previewDiagramProposal(state: CodeImport, candidate: SemanticModelV4, session: DiagramExplorationSession, proposal: DiagramProposal, input: { cursor?: string; limit?: number }, qualityByView?: ReadonlyMap<string, DiagramQualityDiagnostic[]>) {
	const changedViewIds = new Set(proposal.patch.filter(patch => patch.collection === 'views').map(patch => patch.id));
	const selectedViews = candidate.views.filter(view => changedViewIds.has(view.id));
	const viewsById = new Map(selectedViews.map(view => [view.id, view]));
	const elements = new Map(candidate.semantics.elements.map(element => [element.id, element]));
	const evidenceById = new Map(session.evidence.map(entry => [entry.id, entry]));
	const evidence = proposal.readEvidenceIds.map(id => evidenceById.get(id));
	const diagnostics = selectedViews.length ? validateExploration(candidate) : [];
	const views = selectedViews.map(view => ({
		view, readiness: explorationReadiness(candidate, view.id, diagnostics),
		quality: qualityByView?.get(view.id) ?? inspectDiagramQuality(candidate, view),
		...(view.kind === 'activity' && view.interactionId ? { projection: projectDescriptiveActivity(candidate, view.interactionId) } : {}),
		geometry: view.nodes.map(node => ({ ...node, ...notationNodeSize(elements.get(node.elementId)!) }))
	}));
	const images = [];
	for (const view of selectedViews) {
		const svg = renderDiagramPreview(candidate, view);
		if (Buffer.byteLength(svg) > 512 * 1024) { throw new Error('previewArtifactLimit'); }
		const hash = contentHash(svg), path = join(await managed(state.sourceRoot, 'exploration'), 'preview-' + hash + '.svg');
		try { await writeFile(path, svg, { flag: 'wx', mode: 0o600 }); }
		catch (error) {
			if (!(error instanceof Error && (error as NodeJS.ErrnoException).code === 'EEXIST')) { throw error; }
			const info = await lstat(path);
			if (!info.isFile() || info.isSymbolicLink() || info.size > 512 * 1024 || await realpath(path) !== path || contentHash(await readFile(path, 'utf8')) !== hash) { throw new Error('invalidPreviewArtifact'); }
		}
		images.push({ path, viewId: view.id });
	}
	const changes = proposal.patch.map(patch => ({ collection: patch.collection, id: patch.id, before: patch.before === null ? null : JSON.parse(patch.before), after: patch.collection === 'views' ? viewsById.get(patch.id) ?? null : patch.value }));
	const review = { ...(session.workflow === 'project' ? { plan: session.plan ?? null, tasks: session.tasks, proposalIds: projectDrafts(allProposals(session)).map(proposal => proposal.id) } : {}), ...(session.audit ? { auditReport: session.audit.report } : {}), proposalId: proposal.id, baseSemanticRevision: proposal.baseSemanticRevision, readSet: proposal.readSet, queryIds: proposal.queryIds, changes, sourceAnchors: evidence, diagnostics: proposal.diagnostics, views: views.map(({ view, quality }) => ({ view, quality })), images };
	if (Buffer.byteLength(JSON.stringify(review)) > (session.workflow === 'project' ? 8 : 1) * 1024 * 1024) { throw new Error('reviewArtifactLimit'); }
	const reviewFile = join(await managed(state.sourceRoot, 'exploration'), 'review-' + contentHash(canonicalJson(review)) + '.json');
	await atomicJson(reviewFile, review);
	return { proposalId: proposal.id, reviewFile, diff: explorationPage(changes, proposal.fingerprint, { proposalId: proposal.id }, input.cursor, input.limit ?? 12), images, views, evidence, diagnostics: proposal.diagnostics };
}
