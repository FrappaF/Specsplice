import * as dom from '../../../../base/browser/dom.js';
import { localize } from '../../../../nls.js';
import { diagramBudgetExtensionPresets, maximumSafeDiagramExplorationBudget, minimumDiagramExplorationBudget, projectDiagramBudgetPresets, type DiagramExplorationBudget } from '../common/diagramExplorationBudget.js';
import { SpecspliceFormDialog } from './specspliceFormDialog.js';

export type SpecspliceDiagramBudgetFormOptions = { mode: 'default'; budget: DiagramExplorationBudget } | { mode: 'extension'; capacity: DiagramExplorationBudget };

interface BudgetField {
	key: keyof DiagramExplorationBudget;
	unit: number;
	control: HTMLInputElement;
	format(value: number): string;
}

function validateAmount(value: string, minimum: number, unit: number, capacity: number): string | undefined {
	const text = value.trim();
	const amount = Number(text);
	if (!/^\d+$/.test(text) || amount < minimum) {
		return localize('specsplice.diagram.budgetForm.amountMinimum', "Enter a whole number of at least {0}.", minimum);
	}
	const converted = amount * unit;
	if (!Number.isSafeInteger(amount) || !Number.isSafeInteger(converted)) {
		return localize('specsplice.diagram.budgetForm.amountPrecision', "This amount is too large to represent exactly. Enter a smaller whole number.");
	}
	if (converted > capacity) {
		return localize('specsplice.diagram.budgetForm.amountCapacity', "This increase exceeds the remaining numeric capacity. Enter a whole number no greater than {0}.", Math.floor(capacity / unit));
	}
	return undefined;
}

/** Edits a detached default budget or an increase to a saved exploration. */
export class SpecspliceDiagramBudgetForm extends SpecspliceFormDialog {
	private readonly fields: readonly BudgetField[];
	private readonly extension: boolean;

	constructor(parent: HTMLElement, options: SpecspliceDiagramBudgetFormOptions) {
		const extension = options.mode === 'extension';
		super(parent, extension ? {
			title: localize('specsplice.diagram.budgetForm.addTitle', "Add Exploration Budget"),
			description: localize('specsplice.diagram.budgetForm.addHelp', "Increase the budget for this exploration. Your saved drafts and evidence stay available."),
			confirmLabel: localize('specsplice.diagram.budgetForm.add', "Add Budget")
		} : {
			title: localize('specsplice.diagram.budgetForm.defaultTitle', "Default Exploration Budget"),
			description: localize('specsplice.diagram.budgetForm.defaultHelp', "These limits apply when you start a new diagram exploration."),
			confirmLabel: localize('specsplice.diagram.budgetForm.save', "Save Budget")
		});
		this.extension = extension;
		const standard = localize('specsplice.diagram.budgetForm.standard', "Standard");
		const large = localize('specsplice.diagram.budgetForm.large', "Large");
		const presets = extension ? [
			{ value: 'small', label: localize('specsplice.diagram.budgetForm.small', "Small"), budget: diagramBudgetExtensionPresets.small },
			{ value: 'standard', label: standard, budget: diagramBudgetExtensionPresets.standard },
			{ value: 'large', label: large, budget: diagramBudgetExtensionPresets.large }
		] : [
			{ value: 'compact', label: localize('specsplice.diagram.budgetForm.compact', "Compact"), budget: projectDiagramBudgetPresets.compact },
			{ value: 'standard', label: standard, budget: projectDiagramBudgetPresets.standard },
			{ value: 'large', label: large, budget: projectDiagramBudgetPresets.large }
		];
		const initial = extension ? diagramBudgetExtensionPresets.small : options.budget;
		const capacity = extension ? options.capacity : maximumSafeDiagramExplorationBudget;
		const fieldSpecs: { key: keyof DiagramExplorationBudget; unit: number; label: string }[] = [
			{ key: 'maxToolCalls', unit: 1, label: extension ? localize('specsplice.diagram.budgetForm.addCalls', "Additional Local Tool Calls") : localize('specsplice.diagram.budgetForm.calls', "Local Tool Calls") },
			{ key: 'maxReadBytes', unit: 1024, label: extension ? localize('specsplice.diagram.budgetForm.addData', "Additional Retrieved Data (KiB)") : localize('specsplice.diagram.budgetForm.data', "Retrieved Data (KiB)") },
			{ key: 'maxDurationMs', unit: 60_000, label: extension ? localize('specsplice.diagram.budgetForm.addTime', "Additional Time (Minutes)") : localize('specsplice.diagram.budgetForm.time', "Exploration Time (Minutes)") },
			{ key: 'maxModelTurns', unit: 1, label: extension ? localize('specsplice.diagram.budgetForm.addTurns', "Additional Reported Request Turns") : localize('specsplice.diagram.budgetForm.turns', "Reported Request Turns") }
		];
		const initialPreset = extension ? 'small' : presets.find(preset => fieldSpecs.every(field => preset.budget[field.key] === initial[field.key]))?.value ?? 'custom';
		const picker = this.select(this.body, localize('specsplice.diagram.budgetForm.preset', "Budget Preset"), initialPreset, [...presets, { value: 'custom', label: localize('specsplice.diagram.budgetForm.custom', "Custom") }]);
		const grid = dom.append(this.body, dom.$('div.specsplice-form-grid'));
		this.fields = fieldSpecs.map(({ key, unit, label }) => {
			const minimum = extension ? 0 : Math.ceil(minimumDiagramExplorationBudget[key] / unit);
			const available = Number.isSafeInteger(capacity[key]) ? Math.max(0, capacity[key]) : 0;
			const maximum = Math.floor(available / unit);
			const format = (value: number) => String(Math.max(minimum, Math.min(maximum, Math.floor(value / unit))));
			const control = this.text(grid, label, format(initial[key]), { required: true, validate: value => validateAmount(value, minimum, unit, available) });
			control.inputMode = 'numeric';
			return { key, unit, control, format };
		});
		this._register(dom.addDisposableListener(picker, 'change', () => {
			const preset = presets.find(preset => preset.value === picker.value);
			if (!preset) { return; }
			for (const field of this.fields) {
				field.control.value = field.format(preset.budget[field.key]);
				// Refresh the field's validation without reporting a manual edit to the preset selector.
				field.control.dispatchEvent(new Event('input'));
			}
		}));
		this._register(dom.addDisposableListener(this.body, 'input', event => {
			if (this.fields.some(field => field.control === event.target)) { picker.value = 'custom'; }
		}));
	}

	edit(): Promise<DiagramExplorationBudget | undefined> {
		return this.open(() => {
			const budget: DiagramExplorationBudget = { maxToolCalls: 0, maxReadBytes: 0, maxDurationMs: 0, maxModelTurns: 0 };
			for (const field of this.fields) { budget[field.key] = Number(field.control.value.trim()) * field.unit; }
			return budget;
		}, budget => this.extension && !Object.values(budget).some(amount => amount > 0) ? localize('specsplice.diagram.budgetForm.nonzero', "Increase at least one limit.") : undefined);
	}
}
