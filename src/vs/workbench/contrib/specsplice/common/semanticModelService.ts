import { canonicalJson, semanticContent } from './modelSerialization.js';
import { type ModelDiagnostic, type SemanticElement, type SemanticModel, type SemanticRelation } from './modelTypes.js';
import { InvalidSemanticModelError, readSemanticDraftWithDiagnostics } from './modelValidation.js';

const sharedSnapshots = new WeakMap<SemanticModel, { semanticRevision?: string }>();

/** Derived indices may be reused only for a snapshot owned and frozen by the service. */
export function isSharedSemanticSnapshot(model: SemanticModel): boolean {
	return sharedSnapshots.has(model);
}

/** Review guards compare canonical semantic content and intentionally ignore layout-only edits. */
export function getSemanticRevision(model: SemanticModel): string {
	const snapshot = sharedSnapshots.get(model);
	if (!snapshot) { return canonicalJson(semanticContent(model)); }
	return snapshot.semanticRevision ??= canonicalJson(semanticContent(model));
}

/** Semantic documents and diagnostics contain only JSON objects, arrays and scalars. */
function freezeJsonTree<T extends object>(value: T): T {
	const remaining: object[] = [value];
	while (remaining.length) {
		const entry = remaining.pop()!;
		if (Object.isFrozen(entry)) { continue; }
		Object.freeze(entry);
		for (const child of Object.values(entry)) {
			if (child && typeof child === 'object') { remaining.push(child); }
		}
	}
	return value;
}

/** In-memory service consumed by the workbench; persistence belongs to file/editor services. */
export class SemanticModelService {
	private snapshot: { model: SemanticModel; diagnostics: readonly ModelDiagnostic[] };
	private _revision = 0;

	constructor(value: unknown) { this.snapshot = this.read(value); }

	private read(value: unknown) {
		const { model, diagnostics } = readSemanticDraftWithDiagnostics(value);
		if (model.version !== 4 && model.version !== 5 && diagnostics.some(entry => entry.severity === 'error')) {
			throw new InvalidSemanticModelError(diagnostics);
		}
		freezeJsonTree(model);
		sharedSnapshots.set(model, {});
		return { model, diagnostics: freezeJsonTree(diagnostics) };
	}

	/** A detached, mutable copy for consumers that need to edit the document. */
	getSnapshot(): SemanticModel { return structuredClone(this.snapshot.model); }

	/** A deeply immutable snapshot, shared across presentation reads until replacement. */
	getSharedSnapshot(): SemanticModel { return this.snapshot.model; }
	get diagnostics(): readonly ModelDiagnostic[] { return this.snapshot.diagnostics; }
	get revision(): number { return this._revision; }

	getElement(id: string): SemanticElement | undefined {
		const element = this.snapshot.model.semantics.elements.find(element => element.id === id);
		return element && structuredClone(element);
	}

	getRelations(id: string): SemanticRelation[] {
		return structuredClone(this.snapshot.model.semantics.relations.filter(relation => relation.from === id || relation.to === id));
	}

	/** Validate the whole candidate before atomically replacing the previous snapshot. */
	replace(value: unknown): void { this.snapshot = this.read(value); this._revision++; }

	renameElement(id: string, name: string): void {
		this.editElement(id, element => { element.name = name; });
	}

	moveElement(id: string, parentId: string | undefined): void {
		if ((this.snapshot.model.version === 4 || this.snapshot.model.version === 5)) { throw new InvalidSemanticModelError([{ code: 'ownership', severity: 'error', path: '/foundation/ownership', args: [id, 'separateOwnershipAndMembership'] }]); }
		this.editElement(id, element => {
			if (parentId === undefined) {
				delete element.parentId;
			} else {
				element.parentId = parentId;
			}
		});
	}

	setPosition(viewId: string, elementId: string, x: number, y: number): void {
		const candidate = this.getSnapshot();
		const node = candidate.views.find(view => view.id === viewId)?.nodes.find(node => node.elementId === elementId);
		if (!node) {
			throw new InvalidSemanticModelError([{ code: 'missingReference', severity: 'error', path: '/views', args: [viewId, elementId] }]);
		}
		node.x = x;
		node.y = y;
		this.replace(candidate);
	}

	private editElement(id: string, edit: (element: SemanticElement) => void): void {
		const candidate = this.getSnapshot();
		const element = candidate.semantics.elements.find(element => element.id === id);
		if (!element) {
			throw new InvalidSemanticModelError([{ code: 'missingReference', severity: 'error', path: '/semantics/elements', args: [id] }]);
		}
		edit(element);
		this.replace(candidate);
	}
}
