import { localize } from '../../../../nls.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { type IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import { type SemanticModelV4 } from '../common/modelTypes.js';
import { compileModelInteraction, type InteractionReplies } from '../common/modelInteractions.js';
import { specspliceTypedValues as specspliceCriteriaData } from './specspliceTypedValues.js';
import { type InteractionCase, type ProjectCriteria } from '../common/modelProject.js';

export { specspliceTypedValues as specspliceCriteriaData } from './specspliceTypedValues.js';

type Dialogs = Pick<IQuickInputService, 'pick' | 'input'>;
/** Collect authored data through typed native controls; expectations never come from execution. */
export async function editSpecspliceInteractionCriteria(quick: Dialogs, model: SemanticModelV4, previous: ProjectCriteria): Promise<ProjectCriteria | undefined> {
	const interaction = await quick.pick(model.foundation.interactions.filter(entry => entry.execution).map(interaction => ({ label: interaction.id, interaction })), { title: localize('specsplice.criteria.interaction', "Independent Interaction Expectations") }); if (!interaction) { return; }
	const operation = model.foundation.blueprint!.operations.find(operation => operation.id === interaction.interaction.execution!.operationId)!;
	const criterion = await quick.pick(operation.acceptanceCriteria.map(criterion => ({ label: criterion.then, criterion })), { title: localize('specsplice.criteria.criterion', "Business Criterion") }); if (!criterion) { return; }
	const name = await quick.input({ title: localize('specsplice.criteria.name', "Independent Case Name"), validateInput: async value => value.trim() ? undefined : localize('specsplice.criteria.nameRequired', "Enter a case name.") }); if (!name) { return; }
	const { fields } = specspliceCriteriaData(quick, model);
	const input = await fields(operation.inputs); if (!input) { return; }
	const program = compileModelInteraction(model, interaction.interaction.id), replies = await readSpecspliceInteractionReplies(quick, model, interaction.interaction.id); if (!replies) { return; }
	const outcome = await quick.pick([{ label: localize('specsplice.criteria.completed', "Expected Completion"), value: 'completed' as const }, { label: localize('specsplice.criteria.failed', "Expected Failure"), value: 'failed' as const }], { title: localize('specsplice.criteria.expected', "Expected Business Outcome · Authored Independently") }); if (!outcome) { return; }
	let error: string | undefined;
	if (outcome.value === 'failed') { error = (await quick.pick([...new Set(['timeout', 'loopLimit', 'indeterminateGuard', 'ambiguousGuard', ...program.model.foundation.blueprint!.operations.flatMap(operation => operation.errors.map(error => error.code))])].map(code => ({ label: code, code })), { title: localize('specsplice.criteria.failure', "Expected Failure Code") }))?.code; if (!error) { return; } }
	const outputs = outcome.value === 'completed' ? await fields(operation.outputs) : {}; if (!outputs) { return; }
	const calls: string[] = [];
	while (calls.length < 1000) {
		const choice = await quick.pick([{ label: localize('specsplice.criteria.finishCalls', "Finish Expected Call Order"), id: '' }, ...program.model.foundation.occurrences.map(call => ({ label: model.foundation.blueprint!.operations.find(operation => operation.id === call.operationId)!.name, description: call.id, id: call.id }))], { title: localize('specsplice.criteria.order', "Expected Calls · {0} Added", calls.length) }); if (!choice) { return; } if (!choice.id) { break; } calls.push(choice.id);
	}
	const entry: InteractionCase = { id: name.trim() + '.' + generateUuid(), interactionId: interaction.interaction.id, criterionId: criterion.criterion.id, input, replies, expected: { outcome: outcome.value, outputs, calls, ...(error ? { error } : {}) } };
	return { ...structuredClone(previous), revision: generateUuid(), interactions: [...previous.interactions ?? [], entry] };
}

export async function readSpecspliceInteractionReplies(quick: Dialogs, model: SemanticModelV4, interactionId: string): Promise<InteractionReplies | undefined> {
	const { fields, scalar } = specspliceCriteriaData(quick, model);
	const program = compileModelInteraction(model, interactionId), replies: InteractionReplies = {};
	for (const call of program.model.foundation.occurrences) {
		const contract = model.foundation.blueprint!.operations.find(operation => operation.id === call.operationId)!; replies[call.id] = [];
		while (replies[call.id].length < 100) {
			const kind = await quick.pick([{ label: localize('specsplice.criteria.reply', "Add Successful Reply"), value: 'reply' }, ...contract.errors.map(error => ({ label: error.code, value: error.id })), { label: localize('specsplice.criteria.finishReplies', "Finish Replies for This Occurrence"), value: 'done' }], { title: localize('specsplice.criteria.call', "Scripted Data for {0} · {1}", contract.name, call.id) }); if (!kind) { return; } if (kind.value === 'done') { break; }
			const delay = await quick.input({ title: localize('specsplice.criteria.delay', "Reply Delay (Milliseconds)"), value: '0', validateInput: async value => /^\d+$/.test(value) && Number(value) <= 30000 ? undefined : localize('specsplice.criteria.delayRange', "Enter an integer from 0 to 30000.") }); if (delay === undefined) { return; }
			if (kind.value === 'reply') { const outputs = await fields(contract.outputs); if (!outputs) { return; } replies[call.id].push({ delayMs: Number(delay), outputs }); }
			else { const error = contract.errors.find(error => error.id === kind.value)!; const details = await scalar(error.typeId, error.code); if (details === undefined) { return; } replies[call.id].push({ delayMs: Number(delay), error: { code: error.code, details } }); }
		}
	}
	return replies;
}
