import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { SpecspliceDiagramBudgetForm } from '../../browser/specspliceDiagramBudgetForm.js';
import { getDiagramBudgetExtensionCapacity, maximumSafeDiagramExplorationBudget, projectDiagramBudgetPresets } from '../../common/diagramExplorationBudget.js';

suite('Specsplice. diagram budget form', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	let parent: HTMLElement;
	setup(() => { parent = document.body.appendChild(document.createElement('div')); });
	teardown(() => parent.remove());

	function editField(field: HTMLInputElement, value: string): void {
		field.value = value;
		field.dispatchEvent(new Event('input', { bubbles: true }));
	}

	function selectPreset(select: HTMLSelectElement, value: string): void {
		select.value = value;
		select.dispatchEvent(new Event('change', { bubbles: true }));
	}

	test('shows the configured preset and saves explicit custom limits after validation', async () => {
		const form = store.add(new SpecspliceDiagramBudgetForm(parent, { mode: 'default', budget: projectDiagramBudgetPresets.standard }));
		const result = form.edit();
		const preset = form.body.querySelector('select')!;
		const fields = [...form.body.querySelectorAll('input')];
		const values = () => fields.map(field => field.value);
		assert.deepStrictEqual([preset.value, values()], ['standard', ['800', '16384', '180', '64']]);
		selectPreset(preset, 'large');
		assert.deepStrictEqual(values(), ['10000', '32768', '360', '100']);
		editField(fields[0], '1e2');
		form.body.requestSubmit();
		assert.deepStrictEqual([preset.value, fields[0].getAttribute('aria-invalid'), document.activeElement === fields[0]], ['custom', 'true', true]);
		assert.match(fields[0].validationMessage, /Enter a whole number of at least 1/);
		selectPreset(preset, 'compact');
		assert.deepStrictEqual([preset.value, values(), fields[0].getAttribute('aria-invalid')], ['compact', ['400', '8192', '90', '32'], null]);
		for (const [index, value] of ['10001', '32769', '1441', '200'].entries()) { editField(fields[index], value); }
		form.body.requestSubmit();
		assert.deepStrictEqual(await result, { maxToolCalls: 10_001, maxReadBytes: 32_769 * 1024, maxDurationMs: 1_441 * 60_000, maxModelTurns: 200 });
	});

	test('rejects unsafe whole numbers and unit conversions without imposing a policy maximum', async () => {
		const form = store.add(new SpecspliceDiagramBudgetForm(parent, { mode: 'default', budget: projectDiagramBudgetPresets.standard }));
		const result = form.edit();
		const fields = [...form.body.querySelectorAll('input')];
		const safeUnits = [Number.MAX_SAFE_INTEGER, Math.floor(Number.MAX_SAFE_INTEGER / 1024), Math.floor(Number.MAX_SAFE_INTEGER / 60_000), Number.MAX_SAFE_INTEGER];
		for (const [index, amount] of safeUnits.entries()) {
			editField(fields[index], String(amount + 1));
			form.body.requestSubmit();
			assert.match(fields[index].validationMessage, /too large to represent exactly/);
			editField(fields[index], String(amount));
		}
		form.body.requestSubmit();
		assert.deepStrictEqual(await result, { maxToolCalls: safeUnits[0], maxReadBytes: safeUnits[1] * 1024, maxDurationMs: safeUnits[2] * 60_000, maxModelTurns: safeUnits[3] });
	});

	test('clamps extension presets to whole available units and requires a positive increase', async () => {
		const form = store.add(new SpecspliceDiagramBudgetForm(parent, { mode: 'extension', capacity: { maxToolCalls: 5, maxReadBytes: 2500, maxDurationMs: 59_999, maxModelTurns: 2 } }));
		const result = form.edit();
		const preset = form.body.querySelector('select')!;
		const fields = [...form.body.querySelectorAll('input')];
		const values = () => fields.map(field => field.value);
		assert.deepStrictEqual([preset.value, values()], ['small', ['5', '2', '0', '2']]);
		selectPreset(preset, 'large');
		assert.deepStrictEqual(values(), ['5', '2', '0', '2']);
		for (const field of fields) { editField(field, '0'); }
		form.body.requestSubmit();
		assert.match(parent.querySelector('.specsplice-error-notice')?.textContent ?? '', /Increase at least one limit/);
		editField(fields[1], '3');
		form.body.requestSubmit();
		assert.equal(fields[1].getAttribute('aria-invalid'), 'true');
		assert.match(fields[1].validationMessage, /remaining numeric capacity/);
		editField(fields[1], '2');
		form.body.requestSubmit();
		assert.deepStrictEqual(await result, { maxToolCalls: 0, maxReadBytes: 2048, maxDurationMs: 0, maxModelTurns: 0 });
	});

	test('accepts custom increases beyond the old limits without changing extension presets', async () => {
		const form = store.add(new SpecspliceDiagramBudgetForm(parent, { mode: 'extension', capacity: maximumSafeDiagramExplorationBudget }));
		const result = form.edit();
		const preset = form.body.querySelector('select')!;
		const fields = [...form.body.querySelectorAll('input')];
		const values = () => fields.map(field => field.value);
		assert.deepStrictEqual([preset.value, values()], ['small', ['100', '2048', '30', '8']]);
		selectPreset(preset, 'standard');
		assert.deepStrictEqual(values(), ['200', '4096', '60', '16']);
		selectPreset(preset, 'large');
		assert.deepStrictEqual(values(), ['400', '8192', '120', '32']);
		for (const [index, value] of ['20000', '65536', '2880', '250'].entries()) { editField(fields[index], value); }
		form.body.requestSubmit();
		assert.deepStrictEqual(await result, { maxToolCalls: 20_000, maxReadBytes: 64 * 1024 * 1024, maxDurationMs: 48 * 60 * 60_000, maxModelTurns: 250 });
	});

	test('an existing budget at the former ceilings can add time and 200 more request turns', async () => {
		const budget = { maxToolCalls: 10_000, maxReadBytes: 32 * 1024 * 1024, maxDurationMs: 24 * 60 * 60_000, maxModelTurns: 100 };
		const usage = { toolCalls: budget.maxToolCalls, readBytes: budget.maxReadBytes, modelTurns: Array.from({ length: 100 }, (_, index) => String(index)) };
		const capacity = getDiagramBudgetExtensionCapacity(budget, usage, budget.maxDurationMs);
		const form = store.add(new SpecspliceDiagramBudgetForm(parent, { mode: 'extension', capacity }));
		const result = form.edit();
		const fields = [...form.body.querySelectorAll('input')];
		for (const [index, value] of ['0', '0', '30', '200'].entries()) { editField(fields[index], value); }
		form.body.requestSubmit();
		assert.deepStrictEqual(await result, { maxToolCalls: 0, maxReadBytes: 0, maxDurationMs: 30 * 60_000, maxModelTurns: 200 });
	});
});
