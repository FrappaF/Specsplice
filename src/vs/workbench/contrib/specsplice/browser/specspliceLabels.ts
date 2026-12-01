import { localize } from '../../../../nls.js';
import { ElementKind, ModelView, RelationKind } from '../common/modelTypes.js';

export const elementLabels: Record<ElementKind, string> = {
	feature: localize('specsplice.kind.feature', "Feature"), actor: localize('specsplice.kind.actor', "Actor"),
	component: localize('specsplice.kind.component', "Component"), resource: localize('specsplice.kind.resource', "Resource"),
	view: localize('specsplice.kind.view', "Interface"), controller: localize('specsplice.kind.controller', "Controller"),
	contract: localize('specsplice.kind.contract', "Contract"), action: localize('specsplice.kind.action', "Action"), state: localize('specsplice.kind.state', "State"),
	system: localize('specsplice.kind.system', "Software System"),
	container: localize('specsplice.kind.container', "Application / Container"),
	entity: localize('specsplice.kind.entity', "Entity"),
	table: localize('specsplice.kind.table', "Table"),
	class: localize('specsplice.kind.class', "Class"),
	interface: localize('specsplice.kind.interface', "Interface Contract"),
	package: localize('specsplice.kind.package', "Package"),
	deploymentNode: localize('specsplice.kind.deploymentNode', "Deployment Node"),
	artifact: localize('specsplice.kind.artifact', "Artifact"),
	networkNode: localize('specsplice.kind.networkNode', "Network Node"),
	useCase: localize('specsplice.kind.useCase', "Use Case"),
	process: localize('specsplice.kind.process', "Process"),
	dataStore: localize('specsplice.kind.dataStore', "Data Store"),
	decision: localize('specsplice.kind.decision', "Decision"),
	start: localize('specsplice.kind.start', "Start"), end: localize('specsplice.kind.end', "End")
};

export const relationLabels: Record<RelationKind, string> = {
	invocation: localize('specsplice.relation.invocation', "Invocation"), dependency: localize('specsplice.relation.dependency', "Dependency"),
	read: localize('specsplice.relation.read', "Read"), write: localize('specsplice.relation.write', "Write"),
	transition: localize('specsplice.relation.transition', "Transition"), realization: localize('specsplice.relation.realization', "Realization"),
	association: localize('specsplice.relation.association', "Association"),
	inheritance: localize('specsplice.relation.inheritance', "Inheritance"),
	composition: localize('specsplice.relation.composition', "Composition"),
	aggregation: localize('specsplice.relation.aggregation', "Aggregation"),
	implementation: localize('specsplice.relation.implementation', "Implementation"),
	hosting: localize('specsplice.relation.hosting', "Hosts"),
	communication: localize('specsplice.relation.communication', "Communication"),
	dataFlow: localize('specsplice.relation.dataFlow', "Data Flow"),
	include: localize('specsplice.relation.include', "Include"),
	extend: localize('specsplice.relation.extend', "Extend"), controlFlow: localize('specsplice.relation.controlFlow', "Control Flow")
};

export const viewLabels: Record<ModelView['kind'], string> = {
	structure: localize('specsplice.view.structure', "Structure"), activity: localize('specsplice.view.activity', "Activity"),
	sequence: localize('specsplice.view.sequence', "Sequence"), state: localize('specsplice.view.state', "State"),
	c4Context: localize('specsplice.view.c4Context', "C4 · System Context"),
	c4Container: localize('specsplice.view.c4Container', "C4 · Containers"),
	c4Component: localize('specsplice.view.c4Component', "C4 · Components"),
	erd: localize('specsplice.view.erd', "Entity–Relationship"),
	databaseSchema: localize('specsplice.view.databaseSchema', "Database Schema"),
	deployment: localize('specsplice.view.deployment', "Deployment"),
	class: localize('specsplice.view.class', "Class"),
	useCase: localize('specsplice.view.useCase', "Use Case"),
	component: localize('specsplice.view.component', "UML Component"),
	package: localize('specsplice.view.package', "Package"),
	dataFlow: localize('specsplice.view.dataFlow', "Data Flow"),
	network: localize('specsplice.view.network', "Network / Infrastructure")
};
