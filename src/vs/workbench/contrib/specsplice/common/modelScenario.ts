import { type ModelInteraction, type SemanticModelV4 } from './modelTypes.js';

/** A partial order produces layers; peers have no implied temporal relationship. */
export function scenarioLayers(interaction: ModelInteraction): string[][] {
	const nodes = new Map(interaction.occurrenceIds.map(id => [id, { incoming: 0, depth: 0, successors: [] as string[] }]));
	for (const edge of interaction.description?.order ?? []) {
		const before = nodes.get(edge.before), after = nodes.get(edge.after);
		if (before && after) { before.successors.push(edge.after); after.incoming++; }
	}
	const ready = [...nodes.values()].filter(node => node.incoming === 0);
	for (const node of ready) {
		for (const id of node.successors) {
			const next = nodes.get(id)!;
			next.depth = Math.max(next.depth, node.depth + 1);
			if (--next.incoming === 0) { ready.push(next); }
		}
	}
	if (ready.length !== nodes.size) { return []; }
	// Preserve declared occurrence order among peers regardless of edge order.
	const layers: string[][] = [];
	for (const [id, node] of nodes) { (layers[node.depth] ??= []).push(id); }
	return layers;
}

/** Reachability distinguishes topological display layers from semantic temporal order. */
export function scenarioReachability(interaction: ModelInteraction): Map<string, Set<string>> {
	const successors = Map.groupBy(interaction.description?.order ?? [], edge => edge.before);
	const result = new Map<string, Set<string>>();
	for (const id of interaction.occurrenceIds) {
		const reached = new Set<string>(), pending = (successors.get(id) ?? []).map(edge => edge.after);
		while (pending.length) {
			const next = pending.pop()!;
			if (reached.has(next)) { continue; }
			reached.add(next);
			for (const edge of successors.get(next) ?? []) { pending.push(edge.after); }
		}
		result.set(id, reached);
	}
	return result;
}

/** Incomparable occurrences remain uncertain even when drawn on different topological layers. */
export function scenarioUnorderedOccurrences(model: SemanticModelV4, scenarioId: string): Set<string> {
	const scenario = model.foundation.interactions.find(entry => entry.id === scenarioId), unknown = new Set<string>();
	if (!scenario) { return unknown; }
	const reachability = scenarioReachability(scenario);
	const frames = new Set(scenario.frameIds);
	const branchByStep: Map<string, string>[] = [];
	for (const frame of model.foundation.frames) {
		if (!frames.has(frame.id) || frame.kind !== 'unspecified' || !frame.description || !['alt', 'par'].includes(frame.description.operator)) { continue; }
		const branches = new Map<string, string>();
		for (const operand of frame.description.operands) {
			for (const id of operand.steps) { if (!branches.has(id)) { branches.set(id, operand.id); } }
		}
		branchByStep.push(branches);
	}
	for (const [index, first] of scenario.occurrenceIds.entries()) {
		for (let j = index + 1; j < scenario.occurrenceIds.length; j++) {
			const second = scenario.occurrenceIds[j];
			if (!reachability.get(first)?.has(second) && !reachability.get(second)?.has(first)
				&& !branchByStep.some(branches => branches.has(first) && branches.has(second) && branches.get(first) !== branches.get(second))) { unknown.add(first); unknown.add(second); }
		}
	}
	return unknown;
}
