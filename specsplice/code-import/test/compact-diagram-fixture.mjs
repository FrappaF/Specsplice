// Test-only adapters keep existing domain oracles independent of the optimized wire representation.
export function expandDiagramContext(context) {
	if (context.format !== 'compact-v4') { return context; }
	const symbols = context.units.map(([ref, fileIndex, indexed, name, start, end]) => {
		const file = context.files[fileIndex];
		return { ref, file: file.path, language: file.language, name: name ?? file.path, sourceId: indexed ? undefined : null, content: file.fragments.map(fragment => ({ start: Math.max(start, fragment.start), end: Math.min(end, fragment.start + fragment.text.length), fragment })).filter(item => item.end > item.start).map(item => item.fragment.text.slice(item.start - item.fragment.start, item.end - item.fragment.start)).join('') };
	});
	return { ...context, compact: context, project: { ...context.project, files: context.catalogFiles.length ? context.catalogFiles : context.files.map(file => file.path) }, required: context.units.map(([ref, , indexed]) => ({ ref, indexed: !!indexed })), symbols, sourceCatalog: context.catalog.map(([ref, file, indexed, name]) => ({ ref, file: context.catalogFiles[file], indexed: !!indexed, name: name ?? context.catalogFiles[file] })) };
}

export function compactDiagramReply(context, value) {
	const result = compactReply(context, value);
	if (context.workflow !== 'planned-v1') { return result; }
	if (result.plan?.some(item => item.key === 'fixture-containers')) { return result; }
	const refs = [...result.elements.map(item => item.symbol), ...result.concepts.map(item => 'c:' + item.key)];
	const focus = refs.length ? refs : context.responsibilities.map(item => item.ref);
	const first = { ...result.overview, kind: 'structure', feature: null, focus: (focus.length ? focus : [context.required[0]?.ref ?? 'u0']).slice(0, 24) };
	const plan = [first, ...result.diagrams.filter(item => item.nodes.length > 1 || item.relations.length).map(({ nodes, relations, ...item }) => ({ ...item, focus: nodes.slice(0, 24) }))];
	const planned = { notation: { elements: [], relations: [] }, ...result, diagrams: [], plan };
	return context.step === 'project' || context.step === 'overview' ? withFixtureC4Scaffold(context, planned) : planned;
}

/** Explicit authored addition for simulated providers; recorded provider output remains unchanged on disk. */
export function withFixtureC4Scaffold(context, value) {
	if (value.plan.some(item => item.key === 'fixture-containers')) { return value; }
	const source = context.sourceCatalog?.[0]?.ref ?? context.required?.[0]?.ref ?? context.units[0][0];
	const feature = value.features[0]?.key ?? context.features?.[0]?.key;
	const concepts = [
		{ key: 'fixture-system', kind: 'system', name: 'Fixture System', parent: null },
		{ key: 'fixture-container', kind: 'container', name: 'Fixture Runtime', parent: 'c:fixture-system' },
		{ key: 'fixture-component', kind: 'component', name: 'Fixture Module', parent: 'c:fixture-container' }
	].map(item => ({ ...item, feature, description: 'Authored runtime boundary for the simulated test provider.', source }));
	return { ...value, concepts: [...value.concepts, ...concepts], plan: [...value.plan,
		{ key: 'fixture-containers', name: 'Fixture Containers', kind: 'c4Container', feature: null, intent: 'Authored runtime container boundary', focus: ['c:fixture-system', 'c:fixture-container'] },
		{ key: 'fixture-components', name: 'Fixture Components', kind: 'c4Component', feature: null, intent: 'Authored internal runtime responsibility', focus: ['c:fixture-container', 'c:fixture-component'] }
	] };
}

export const isFixtureArchitectureElement = element => ['Fixture System', 'Fixture Runtime', 'Fixture Module'].includes(element.name);
export const domainElements = model => model.semantics.elements.filter(element => !isFixtureArchitectureElement(element));
export const domainViews = model => model.views.filter(view => !['Fixture Containers', 'Fixture Components'].includes(view.name));
export const domainNodes = (model, view) => view.nodes.filter(node => !isFixtureArchitectureElement(model.semantics.elements.find(element => element.id === node.elementId)));

/** Simulated view construction is deliberately separate from real-model replay. */
export function plannedDiagramReply(context) {
	if (context.diagram.kind === 'c4Container' || context.diagram.kind === 'c4Component') {
		const nodes = context.diagram.focus;
		return { connections: [], questions: [], nodes, relations: context.graph.relations.filter(item => nodes.includes(item.from) && nodes.includes(item.to)).map(item => item.key) };
	}
	const connected = new Set(context.graph.relations.flatMap(item => [item.from, item.to]));
	return { ...(context.notationRule ? { connections: [] } : {}), questions: [], nodes: context.graph.elements.filter(item => !connected.size || connected.has(item.ref)).map(item => item.ref).slice(0, 24), relations: context.graph.relations.map(item => item.key) };
}

function compactReply(context, value) {
	if (!context.step) { return value; }
	if (value.coverage) {
		if (value.overview) { return value; }
		const first = value.diagrams[0] ?? { key: 'overview', name: 'System Overview', intent: 'AI-declared responsibilities' };
		return { ...value, overview: { key: first.key, name: first.name, intent: first.intent }, diagrams: value.diagrams.slice(1) };
	}
	const rows = context.step === 'overview' ? context.sourceCatalog : context.required;
	const entries = rows.map(row => {
		const omission = value.omissions?.find(item => item.symbol === row.ref);
		const source = value.concepts.find(item => item.source === row.ref);
		let target = value.elements.some(item => item.symbol === row.ref) ? row.ref : omission ? omission.representedBy : source ? 'c:' + source.key : undefined;
		let reason = omission?.reason;
		if (target === undefined && context.step === 'overview') { target = context.priorCoverage.targets[row.ref]; reason = undefined; }
		if (target?.startsWith('x:')) { return [row.ref, target]; }
		if (target === null && reason) { return [row.ref, 'x:framework']; }
		return [row.ref, target ?? 'x:unexplained'];
	});
	const { omissions, ...rest } = value;
	const first = value.diagrams[0] ?? { key: 'overview', name: 'System Overview', intent: 'AI-declared responsibilities' };
	const overview = { key: first.key, name: first.name, intent: first.intent };
	rest.diagrams = value.diagrams.slice(1);
	return { ...rest, overview, coverage: { targets: Object.fromEntries(entries) } };
}
