import { localize } from '../../../../nls.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { type IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import { type ProjectCriteria, type PredicateCase } from '../common/modelProject.js';
import { type SemanticModelV4 } from '../common/modelTypes.js';
import { type ModelValue } from '../common/modelValues.js';
import { canonicalJson } from '../common/modelSerialization.js';
import { specspliceTypedValues } from './specspliceTypedValues.js';

type Dialogs = Pick<IQuickInputService, 'pick' | 'input'>;
const outcomes: { label: string; value: PredicateCase['expected'] }[] = [
	{ label: localize('specsplice.pure.true', "Satisfied"), value: true },
	{ label: localize('specsplice.pure.false', "Not Satisfied"), value: false },
	{ label: localize('specsplice.pure.unknown', "Indeterminate"), value: null },
	{ label: localize('specsplice.pure.error', "Input Type Error"), value: 'typeError' },
	{ label: localize('specsplice.expression.zero', "Division by Zero"), value: 'arithmeticZero' },
	{ label: localize('specsplice.expression.precision', "Nonintegral Result or Integer Overflow"), value: 'arithmeticPrecision' }
];

/** Inputs and expected outcomes are authored independently; this editor never executes the predicate. */
export async function editSpecsplicePredicateCriteria(quick: Dialogs, model: SemanticModelV4, previous: ProjectCriteria): Promise<ProjectCriteria | undefined> {
	const names = new Map([...model.foundation.blueprint?.operations.flatMap(operation => [...operation.inputs, ...operation.outputs]) ?? [], ...model.foundation.types.flatMap(type => type.fields)].map(field => [field.id ?? field.name, field.name]));
	const describe = (value: ModelValue): string => Array.isArray(value) ? value.map(describe).join(', ') : value && typeof value === 'object' ? Object.entries(value).map(([id, child]) => `${names.get(id) ?? id}: ${describe(child)}`).join(' · ') : value === null ? localize('specsplice.criteria.null', "Null") : value === true ? localize('specsplice.criteria.true', "True") : value === false ? localize('specsplice.criteria.false', "False") : String(value);
	const chosen = await quick.pick([{ label: localize('specsplice.criteria.addPredicate', "Add Predicate Test Case"), entry: undefined }, ...previous.cases.map(entry => ({ label: entry.id, description: describe(entry.input), entry: entry as PredicateCase | undefined }))], { title: localize('specsplice.pure.criteria', "Independent Business Expectations") }); if (!chosen) { return; }
	let entry = chosen.entry ? structuredClone(chosen.entry) : undefined;
	let change: 'input' | 'expected' | 'new' = 'new';
	if (entry) {
		const action = await quick.pick([{ label: localize('specsplice.criteria.inputs', "Edit Inputs"), value: 'input' as const }, { label: localize('specsplice.criteria.expectedEdit', "Edit Expected Result"), value: 'expected' as const }, { label: localize('specsplice.criteria.delete', "Delete Case"), value: 'delete' as const }], { title: entry.id }); if (!action) { return; }
		if (action.value === 'delete') {
			const choices = [{ label: localize('specsplice.criteria.keep', "Keep Case"), remove: false }, { label: localize('specsplice.criteria.delete', "Delete Case"), remove: true }];
			if (!(await quick.pick(choices, { title: localize('specsplice.criteria.deleteConfirm', "Delete Case: {0}?", entry.id), activeItem: choices[0] }))?.remove) { return; }
			const id = entry.id;
			return { ...structuredClone(previous), cases: previous.cases.filter(current => current.id !== id), revision: generateUuid() };
		}
		change = action.value;
	} else {
		const candidates = (model.foundation.predicates ?? []).flatMap(predicate => {
			const operation = model.foundation.blueprint?.operations.find(operation => operation.id === predicate.operationId);
			return operation?.acceptanceCriteria.length ? [{ label: operation.name, description: predicate.phase === 'pre' ? localize('specsplice.predicate.pre', "Precondition · Inputs Only") : localize('specsplice.predicate.post', "Postcondition · Inputs and Outputs"), predicate, operation }] : [];
		});
		if (!candidates.length) { throw new Error(localize('specsplice.criteria.prerequisite', "Add a Predicate and an Acceptance Criterion to the Operation Before Creating a Test Case.")); }
		const target = candidates.length === 1 ? candidates[0] : await quick.pick(candidates, { title: localize('specsplice.criteria.predicateTarget', "Predicate to Test") });
		if (!target) { return; }
		const criteria = target.operation.acceptanceCriteria;
		const criterion = criteria.length === 1 ? criteria[0] : (await quick.pick(criteria.map(criterion => ({ label: criterion.then, criterion })), { title: localize('specsplice.criteria.criterion', "Business Criterion") }))?.criterion;
		if (!criterion) { return; }
		const name = await quick.input({
			title: localize('specsplice.criteria.name', "Independent Case Name"),
			prompt: localize('specsplice.criteria.nameScope', "Case for {0} · {1}", target.operation.name, criterion.then),
			showConfirmButton: true,
			validateInput: async value => !value.trim() ? localize('specsplice.criteria.nameRequired', "Enter a case name.") : previous.cases.some(entry => entry.id === value.trim()) ? localize('specsplice.criteria.duplicateName', "A case with this name already exists.") : undefined
		});
		if (name === undefined) { return; }
		entry = { id: name.trim(), predicateId: target.predicate.id, criterionId: criterion.id, input: {}, expected: null };
	}
	if (change === 'new' || change === 'input') {
		const predicate = model.foundation.predicates?.find(predicate => predicate.id === entry.predicateId);
		const operation = model.foundation.blueprint?.operations.find(operation => operation.id === predicate?.operationId);
		if (!predicate || !operation) { throw new Error(localize('specsplice.criteria.missingTarget', "The Predicate or Operation Is No Longer Available. Reopen the Current Model.")); }
		const input = await specspliceTypedValues(quick, model, { negativeCases: true }).fields([...operation.inputs, ...(predicate.phase === 'post' ? operation.outputs : [])], 0, change === 'new' ? undefined : entry.input); if (!input) { return; } entry.input = input;
	}
	if (change === 'new' || change === 'expected') {
		const current = change === 'new' ? undefined : outcomes.find(outcome => outcome.value === entry.expected);
		const expected = await quick.pick(outcomes, { title: localize('specsplice.pure.expected', "Expected Result · Independent of the Generator"), activeItem: current, placeHolder: current ? localize('specsplice.pure.currentExpected', "Current expectation: {0}", current.label) : undefined }); if (!expected) { return; } entry.expected = expected.value;
	}
	const cases = chosen.entry ? previous.cases.map(current => current.id === entry.id ? entry : current) : [...previous.cases, entry];
	return canonicalJson(cases) === canonicalJson(previous.cases) ? undefined : { ...structuredClone(previous), cases, revision: generateUuid() };
}
