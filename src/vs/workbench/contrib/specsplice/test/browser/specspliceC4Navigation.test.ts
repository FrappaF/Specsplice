import assert from 'assert';
import '../../browser/media/specsplice.css';
import * as dom from '../../../../../base/browser/dom.js';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { type ThemeIcon } from '../../../../../base/common/themables.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IQuickInputService } from '../../../../../platform/quickinput/common/quickInput.js';
import { InMemoryStorageService } from '../../../../../platform/storage/common/storage.js';
import { SpecspliceCanvasController } from '../../browser/specspliceCanvasController.js';
import { SpecspliceCanvasSurface } from '../../browser/specspliceCanvasSurface.js';
import { SpecspliceControls } from '../../browser/specspliceControls.js';
import { SpecspliceProjectService } from '../../browser/specspliceProjectService.js';
import { type ModelView } from '../../common/modelTypes.js';
import { resolveC4DrillDown } from '../../common/modelBlueprint.js';
import { blueprintFixture } from '../common/blueprintFixture.js';

suite('Specsplice C4 canvas navigation', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	let root: HTMLElement;
	setup(() => {
		root = dom.append(document.body, dom.$('section.specsplice-shell.specsplice-canvas-mode'));
		root.style.cssText = 'position:relative;width:1200px;height:900px';
	});
	teardown(() => root.remove());

	function fixture(options: { editable?: boolean; missing?: boolean; multiple?: boolean; choice?: 'last' | 'cancel'; animation?: Promise<boolean>; realAnimation?: boolean; rejectOpen?: boolean } = {}) {
		const model = structuredClone(blueprintFixture);
		const source = model.views.find(view => view.kind === 'c4Container')!;
		const existing = model.views.find(view => view.kind === 'c4Component')!;
		if (options.missing) { model.views = model.views.filter(view => view.kind !== 'c4Component'); }
		if (options.multiple) { model.views.push({ ...structuredClone(existing), id: 'alternative', name: 'Alternative Components' }); }
		const calls: { source: string; element: string; view?: string }[] = [];
		const animations: string[] = [];
		const arrivals: string[] = [];
		const errors: string[] = [];
		let pending: Promise<void> | undefined;
		const controls = store.add(new SpecspliceControls(error => errors.push(String(error))));
		const project = Object.assign(new (mock<SpecspliceProjectService>())(), {
			model, activeView: source, selectedId: 'container.api', section: 'diagram', editable: options.editable ?? true, documentVersion: '1',
			readiness: () => ({ diagnostics: [] }),
			selectElement: (id: string) => { project.selectedId = id; },
			showDiagram: (id: string) => { project.activeView = model.views.find(view => view.id === id)!; render(); },
			openC4DrillDown: (sourceId: string, elementId: string, viewId?: string) => {
				calls.push({ source: sourceId, element: elementId, view: viewId });
				if (options.rejectOpen) { return false; }
				const target = resolveC4DrillDown(model, sourceId, elementId)!;
				let view = target.views.find(view => view.id === viewId) ?? target.views[0];
				if (!view) {
					view = { id: 'created', name: 'API Components', kind: target.kind, subjectId: elementId, contextIds: [], nodes: [{ elementId, x: 0, y: 0 }], relationIds: [] };
					model.views.push(view);
				}
				project.showDiagram(view.id);
				return true;
			}
		});
		const canvas = store.add(new SpecspliceCanvasController({ root }, controls, project, store.add(new InMemoryStorageService()), () => false));
		if (!options.realAnimation) {
			canvas.animateDrillDown = async id => { animations.push(id); return options.animation ?? true; };
			canvas.finishDrillDown = direction => { arrivals.push(direction); };
		}
		const render = () => {
			canvas.cancelDrillDown();
			if (canvas.cameraKey) { canvas.cameras.set(canvas.cameraKey, { ...canvas.camera }); }
			if (canvas.cameraKey !== project.activeView.id) {
				canvas.cameraKey = project.activeView.id;
				canvas.camera = canvas.cameras.get(canvas.cameraKey) ?? { x: 80, y: 112, zoom: 1 };
			}
			canvas.interactions.clear();
			controls.render(root, () => {
				dom.clearNode(root);
				const viewport = dom.append(root, dom.$('div.specsplice-canvas-scroll'));
				viewport.style.cssText = 'position:relative;width:1200px;height:900px';
				surface.renderCanvas(viewport, model, project.activeView);
				surface.renderCanvasMenus(root, project.activeView);
				canvas.applyCamera();
			});
		};
		const button = (parent: HTMLElement, label: string, action: () => void | Promise<void>, id?: string) => controls.button(parent, label, () => {
			const result = action();
			if (result) { pending = result; }
			return result;
		}, id);
		const host = Object.assign(new (mock<ConstructorParameters<typeof SpecspliceCanvasSurface>[0]>())(), {
			root, render, button,
			iconButton: (parent: HTMLElement, label: string, _icon: ThemeIcon, action: () => void | Promise<void>, id?: string) => button(parent, label, action, id),
			paragraph: (parent: HTMLElement, text: string) => { dom.append(parent, dom.$('p')).textContent = text; }
		});
		const quick = Object.assign(new (mock<IQuickInputService>())(), { pick: async (items: { label: string; view: ModelView }[]) => options.choice === 'cancel' ? undefined : items.at(-1) });
		const notifications = Object.assign(new (mock<INotificationService>())(), { error: (error: Error | string) => { errors.push(String(error)); } });
		const surface = new SpecspliceCanvasSurface(host, canvas, controls, project, new (mock<ICommandService>())(), quick, new (mock<IContextMenuService>())(), notifications);
		render();
		return { surface, canvas, project, model, source, existing, calls, animations, arrivals, errors, render, settle: () => pending ?? Promise.resolve() };
	}

	const explore = (name = 'API') => {
		const button = [...root.querySelectorAll<HTMLButtonElement>('.specsplice-c4-drilldown')].find(button => button.textContent === `Explore Components: ${name}`);
		assert.ok(button); return button;
	};
	const node = (id = 'container.api') => root.querySelector<HTMLButtonElement>(`.specsplice-node[data-element-id="${id}"]`)!;
	const back = (name: string) => {
		const button = [...root.querySelectorAll('button')].find(button => button.textContent === `Back to ${name}`);
		assert.ok(button); return button;
	};

	test('the separate zoom affordance opens existing components and returns focus to the container', async () => {
		const f = fixture();
		assert.strictEqual(explore().closest('.specsplice-node'), null);
		explore().click(); await f.settle();
		const back = [...root.querySelectorAll('button')].find(button => button.textContent === `Back to ${f.source.name}`)!;
		assert.ok(back);
		assert.deepStrictEqual({ view: f.project.activeView.id, selected: document.activeElement === root.querySelector('.specsplice-canvas-scroll'), count: f.model.views.length, directions: f.arrivals }, { view: f.existing.id, selected: true, count: blueprintFixture.views.length, directions: ['in'] });
		back.click();
		assert.deepStrictEqual({ view: f.project.activeView.id, element: f.project.selectedId, focused: document.activeElement === node(), directions: f.arrivals, errors: f.errors }, { view: f.source.id, element: 'container.api', focused: true, directions: ['in', 'out'], errors: [] });
	});

	test('Alt+Enter explores the focused node without opening its property inspector', async () => {
		const f = fixture();
		assert.strictEqual(node().getAttribute('aria-keyshortcuts'), 'Alt+Enter');
		node().focus();
		node().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', altKey: true, bubbles: true, cancelable: true }));
		await Promise.resolve(); await Promise.resolve();
		assert.deepStrictEqual({ view: f.project.activeView.id, calls: f.calls.length, inspector: f.surface.inspectorOpen, errors: f.errors }, { view: f.existing.id, calls: 1, inspector: false, errors: [] });
	});

	test('missing components open the empty scoped canvas with guidance', async () => {
		const f = fixture({ missing: true });
		await f.surface.drillDown('container.api');
		assert.deepStrictEqual({ subject: f.project.activeView.subjectId, nodes: [...root.querySelectorAll<HTMLElement>('.specsplice-node')].map(node => node.dataset.elementId), empty: root.querySelector('.specsplice-c4-empty')?.textContent, calls: f.calls.length, errors: f.errors }, { subject: 'container.api', nodes: ['container.api'], empty: 'No components yet. Use Add Element to design the inside of this container.', calls: 1, errors: [] });
	});

	test('read-only models retain existing navigation and explain a missing destination', async () => {
		const f = fixture({ editable: false });
		const missing = explore('Store');
		assert.deepStrictEqual({ existingDisabled: explore().disabled, missingDisabled: missing.disabled, reason: missing.getAttribute('aria-description') }, { existingDisabled: false, missingDisabled: true, reason: 'No detail diagram exists. Open an editable project to create it.' });
		missing.click();
		await f.surface.drillDown('container.store');
		assert.strictEqual(f.calls.length, 0);
		await f.surface.drillDown('container.api');
		assert.deepStrictEqual({ view: f.project.activeView.id, calls: f.calls.length, errors: f.errors }, { view: f.existing.id, calls: 1, errors: [] });
	});

	test('multiple component views honor the selected destination', async () => {
		const f = fixture({ multiple: true });
		await f.surface.drillDown('container.api');
		assert.deepStrictEqual({ view: f.project.activeView.id, requested: f.calls[0].view, errors: f.errors }, { view: 'alternative', requested: 'alternative', errors: [] });
	});

	test('cancelling the view chooser leaves the source visible without animation', async () => {
		const f = fixture({ multiple: true, choice: 'cancel' });
		await f.surface.drillDown('container.api');
		assert.deepStrictEqual({ view: f.project.activeView.id, calls: f.calls, animations: f.animations, errors: f.errors }, { view: f.source.id, calls: [], animations: [], errors: [] });
	});

	test('repeated activation and a document edit during the transition cannot navigate a stale view', async () => {
		const animation = new DeferredPromise<boolean>();
		const f = fixture({ animation: animation.p });
		const first = f.surface.drillDown('container.api');
		await f.surface.drillDown('container.api');
		f.project.documentVersion = '2';
		await animation.complete(true); await first;
		assert.deepStrictEqual({ view: f.project.activeView.id, calls: f.calls, animations: f.animations, errors: f.errors }, { view: f.source.id, calls: [], animations: ['container.api'], errors: [] });
	});

	test('real zoom animation preserves the source camera through navigation and return', async () => {
		const f = fixture({ realAnimation: true });
		const camera = { x: 120, y: 220, zoom: 0.75 };
		f.canvas.camera = { ...camera }; f.canvas.applyCamera();
		const departure = f.canvas.canvasContent!;
		const navigating = f.surface.drillDown('container.api');
		assert.strictEqual(departure.getAnimations().length, 1);
		assert.deepStrictEqual(f.canvas.camera, camera);
		await navigating;
		assert.deepStrictEqual({ view: f.project.activeView.id, cached: f.canvas.cameras.get(f.source.id), departureAnimations: departure.getAnimations().length }, { view: f.existing.id, cached: camera, departureAnimations: 0 });
		const arrival = f.canvas.canvasContent!;
		await Promise.all(arrival.getAnimations().map(animation => animation.finished));
		back(f.source.name).click();
		assert.deepStrictEqual({ view: f.project.activeView.id, camera: f.canvas.camera, errors: f.errors }, { view: f.source.id, camera, errors: [] });
	});

	test('panning during a real zoom cancels navigation and keeps the new camera', async () => {
		const f = fixture({ realAnimation: true });
		const navigating = f.surface.drillDown('container.api');
		assert.strictEqual(f.canvas.canvasContent!.getAnimations().length, 1);
		const camera = { x: 160, y: 240, zoom: 0.8 };
		f.canvas.camera = { ...camera }; f.canvas.applyCamera();
		await navigating;
		assert.deepStrictEqual({ view: f.project.activeView.id, camera: f.canvas.camera, calls: f.calls, activeAnimations: f.canvas.canvasContent!.getAnimations().length, errors: f.errors }, { view: f.source.id, camera, calls: [], activeAnimations: 0, errors: [] });
	});

	test('a rejected destination restores the source after the real departure animation', async () => {
		const f = fixture({ realAnimation: true, rejectOpen: true });
		await f.surface.drillDown('container.api');
		assert.deepStrictEqual({ view: f.project.activeView.id, calls: f.calls.length, animations: f.canvas.canvasContent!.getAnimations().length, opacity: dom.getWindow(root).getComputedStyle(f.canvas.canvasContent!).opacity, errors: f.errors }, { view: f.source.id, calls: 1, animations: 0, opacity: '1', errors: [] });
	});

	test('nested C4 exploration retains both return levels across synchronous project renders', async () => {
		const f = fixture();
		const context = f.model.views.find(view => view.kind === 'c4Context')!;
		f.project.showDiagram(context.id);
		await f.surface.drillDown('system.shop');
		assert.strictEqual(f.project.activeView.id, f.source.id);
		await f.surface.drillDown('container.api');
		assert.strictEqual(f.project.activeView.id, f.existing.id);
		back(f.source.name).click();
		assert.strictEqual(f.project.activeView.id, f.source.id);
		back(context.name).click();
		assert.deepStrictEqual({ view: f.project.activeView.id, selected: f.project.selectedId, focused: document.activeElement === node('system.shop'), directions: f.arrivals, errors: f.errors }, { view: context.id, selected: 'system.shop', focused: true, directions: ['in', 'in', 'out', 'out'], errors: [] });
	});
});
