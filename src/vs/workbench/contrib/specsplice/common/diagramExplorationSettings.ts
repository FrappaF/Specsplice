import { getCliReasoningEffort, type CliReasoningEffort } from './aiReasoningEffort.js';
import { defaultDiagramCheckpointTimeoutMinutes, maxDiagramCheckpointTimeoutMinutes } from './codeBridge.js';

export const diagramCheckpointTimeoutSetting = 'specsplice.diagramImport.checkpointTimeoutMinutes';
export const diagramCheckpointReasoningEffortSetting = 'specsplice.diagramImport.reasoningEffort';
export const diagramExplorationBudgetSetting = 'specsplice.diagramImport.explorationBudget';
export const defaultDiagramCheckpointReasoningEffort = 'medium';

export function isDiagramCheckpointTimeoutMinutes(value: unknown): value is number {
	return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= maxDiagramCheckpointTimeoutMinutes;
}

export function getDiagramCheckpointTimeoutMinutes(value: unknown): number {
	return isDiagramCheckpointTimeoutMinutes(value) ? value : defaultDiagramCheckpointTimeoutMinutes;
}

export function getDiagramReasoningEffort(provider: 'codex' | 'claude', value: unknown, checkpoint: boolean): CliReasoningEffort {
	if ((value === 'auto' || value === undefined) && checkpoint && provider === 'codex') {
		return defaultDiagramCheckpointReasoningEffort;
	}
	return getCliReasoningEffort(provider, value);
}
