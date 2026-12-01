export const cliReasoningEfforts = ['inherit', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'] as const;
export type CliReasoningEffort = typeof cliReasoningEfforts[number];

export const aiReasoningEffortSetting = 'specsplice.ai.reasoningEffort';

export function cliReasoningEffortsFor(provider: 'codex' | 'claude'): readonly CliReasoningEffort[] {
	return provider === 'codex'
		? cliReasoningEfforts.filter(effort => effort !== 'max')
		: ['inherit', 'low', 'medium', 'high', 'xhigh', 'max'];
}

export function getCliReasoningEffort(provider: 'codex' | 'claude', value: unknown): CliReasoningEffort {
	return cliReasoningEffortsFor(provider).find(effort => effort === value) ?? 'inherit';
}

/** Use the original CLI configuration when no effort override was selected. */
export function cliReasoningEffortArgs(provider: 'codex' | 'claude', value: CliReasoningEffort | undefined): string[] {
	const effort = getCliReasoningEffort(provider, value);
	if (effort === 'inherit') { return []; }
	return provider === 'codex' ? ['-c', `model_reasoning_effort=${JSON.stringify(effort)}`] : ['--effort', effort];
}
