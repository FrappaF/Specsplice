import { readExplorationSource } from '../code-import/explorationIndex.ts';
import type { CodeImport } from '../code-import/importCode.ts';
import { contentHash } from '../runtime/sourceChanges.ts';
import { canonicalJson } from '../../src/vs/workbench/contrib/specsplice/common/modelSerialization.ts';
import type { DiagramCheckpoint } from './diagramCheckpoint.ts';
import type { DiagramExplorationSession } from './diagramSession.ts';

type SourceRead = Parameters<typeof readExplorationSource>[1];
type SourceExcerpt = { id: string; file: string; revision: string; start: number; end: number; text: string };

/** Reuse only complete ranges from successful source reads. Search results can cover a whole symbol while disclosing only its header. */
export async function reusableCheckpointEvidence(state: CodeImport, session: DiagramExplorationSession, checkpoint: DiagramCheckpoint, turnId: string, availableBytes: number, signal?: AbortSignal): Promise<SourceExcerpt[]> {
	if (availableBytes < 256) { return []; }
	const feature = session.featureCatalog?.features.find(feature => feature.id === checkpoint.nextFeatureId);
	const item = session.plan?.items.find(item => item.id === checkpoint.nextTaskId);
	const taskIds = new Set([checkpoint.nextTaskId, item?.parentId, ...item?.dependsOn ?? []]);
	const proposalIds = new Set(session.tasks.filter(task => taskIds.has(task.id)).map(task => task.proposalId));
	const preferredIds = new Set([...(feature?.evidenceIds ?? []), ...session.proposals.filter(proposal => proposalIds.has(proposal.id)).flatMap(proposal => proposal.readEvidenceIds)]);
	const preferredFiles = new Set(session.evidence.filter(record => preferredIds.has(record.id)).map(record => record.file));
	const reads = new Map<string, { id: string; symbolId?: string }>();
	const legacyReads = new Map<string, Set<string>>();
	for (const call of session.calls) {
		if (!/^(specsplice|ordito|ade)_source_read$/.test(call.tool) || call.status !== 'complete' || call.diagnostics?.length || call.turnId === turnId) { continue; }
		if (call.sourceRead) {
			reads.set(call.sourceRead.id, call.sourceRead);
		} else {
			const fingerprints = legacyReads.get(call.tool) ?? new Set<string>();
			fingerprints.add(call.fingerprint);
			legacyReads.set(call.tool, fingerprints);
		}
	}
	const candidates = session.evidence.filter(record => (reads.has(record.id) || legacyReads.size) && (!feature || preferredFiles.has(record.file)) && Number.isSafeInteger(record.start) && Number.isSafeInteger(record.end) && record.start >= 0 && record.end > record.start && record.end - record.start <= 8192).reverse();
	// Prefer active feature and prerequisite evidence, then other recent reads. Return one range per file.
	const rank = (record: typeof candidates[number]) => preferredIds.has(record.id) ? 0 : preferredFiles.has(record.file) ? 1 : 2;
	candidates.sort((left, right) => rank(left) - rank(right) || Number(reads.has(right.id)) - Number(reads.has(left.id)));
	const excerpts: SourceExcerpt[] = [], files = new Set<string>();
	let remaining = Math.min(12 * 1024, availableBytes) - 2; // JSON array brackets
	let readsAttempted = 0;
	for (const record of candidates.slice(0, 64)) {
		signal?.throwIfAborted();
		if (excerpts.length >= 6 || readsAttempted >= 12 || remaining < 256) { break; }
		if (files.has(record.file) || record.end - record.start > remaining) { continue; }
		const previous = reads.get(record.id);
		let input: SourceRead | undefined;
		if (previous) {
			input = { file: record.file, symbolId: previous.symbolId, revision: record.revision, start: record.start, end: record.end };
		} else {
			// Old journals lack the returned ID. An exact request fingerprint proves a previous full-file or explicit-range read.
			const fileRead = { file: record.file, revision: record.revision };
			input = [fileRead, { ...fileRead, start: record.start, end: record.end }].find(args => [...legacyReads].some(([tool, fingerprints]) => fingerprints.has(contentHash(canonicalJson({ tool, args })))));
		}
		if (!input) { continue; }
		readsAttempted++;
		try {
			// The ordinary read enforces current scope, safe paths, file hash, UTF-16 bounds and source identity.
			const { evidence, text } = await readExplorationSource(state, input);
			if (evidence.id !== record.id) { continue; }
			const excerpt = { id: evidence.id, file: evidence.file, revision: evidence.revision, start: evidence.start, end: evidence.end, text };
			const bytes = Buffer.byteLength(JSON.stringify(excerpt)) + (excerpts.length ? 1 : 0);
			if (bytes > remaining) { continue; }
			excerpts.push(excerpt);
			files.add(evidence.file);
			remaining -= bytes;
		} catch { /* Missing, stale, excluded or redirected files contribute no saved text. */ }
	}
	signal?.throwIfAborted();
	return excerpts;
}
