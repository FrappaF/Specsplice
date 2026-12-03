import { notationBoundaries, notationNodeSize } from './diagramLayout.js';
import { deploymentBoundaryHeader, type DiagramObstacle, routeDiagramConnections } from './diagramRouting.js';
import { type ModelView, type SemanticModel } from './modelTypes.js';
import { isSharedSemanticSnapshot } from './semanticModelService.js';
import { getNavigationElements } from './visualNavigation.js';

function layoutCanvas(model: SemanticModel, view: ModelView) {
	const elements = getNavigationElements(model);
	const boundaryBoxes = notationBoundaries(model, view);
	const boundariesById = new Map(boundaryBoxes.map(box => [box.elementId, box]));
	const boxes = view.nodes.map((node): DiagramObstacle => {
		const element = elements.get(node.elementId)!;
		const outline = element.kind === 'decision' ? 'diamond' : element.kind === 'start' || element.kind === 'end' ? 'ellipse' : undefined;
		const boundary = boundariesById.get(node.elementId);
		if (boundary && element.kind === 'deploymentNode') {
			return { id: node.elementId, ...deploymentBoundaryHeader(boundary, element.name) };
		}
		return { id: node.elementId, outline, ...notationNodeSize(element), ...(boundary ? { x: boundary.x + 12, y: boundary.y + 6, height: 32 } : { x: node.x, y: node.y }) };
	});
	const relationIds = new Set(view.relationIds);
	const relationships = model.semantics.relations.filter(relation => relationIds.has(relation.id));
	const routes = routeDiagramConnections(boxes, relationships);
	const connections = relationships.map(relation => ({ relation, route: routes.get(relation.id) }));
	let left = boxes[0]?.x ?? 0, top = boxes[0]?.y ?? 0;
	let right = left, bottom = top;
	for (const box of [...boxes, ...boundaryBoxes]) {
		left = Math.min(left, box.x); top = Math.min(top, box.y);
		right = Math.max(right, box.x + box.width); bottom = Math.max(bottom, box.y + box.height);
	}
	for (const { route } of connections) {
		for (const point of route ?? []) {
			left = Math.min(left, point.x); top = Math.min(top, point.y);
			right = Math.max(right, point.x); bottom = Math.max(bottom, point.y);
		}
	}
	const bounds = { left, top, right, bottom };
	const positions = new Map(boxes.map(box => [box.id, box]));
	return { boxes, positions, connections, bounds, boundaryBoxes, boundariesById };
}

const geometries = new WeakMap<ModelView, { model: SemanticModel; layout: ReturnType<typeof layoutCanvas> }>();

/** Reuse world-space geometry when revisiting a view of the same immutable project snapshot. */
export function getCanvasGeometry(model: SemanticModel, view: ModelView): ReturnType<typeof layoutCanvas> {
	if (!isSharedSemanticSnapshot(model) || !model.views.includes(view)) { return layoutCanvas(model, view); }
	const cached = geometries.get(view);
	if (cached?.model === model) { return cached.layout; }
	const layout = layoutCanvas(model, view);
	geometries.set(view, { model, layout });
	return layout;
}
