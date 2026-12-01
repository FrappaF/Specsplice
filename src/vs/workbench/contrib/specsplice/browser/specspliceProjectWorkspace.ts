import { specspliceErrorNotification } from './specspliceErrors.js';
import { localize, localize2 } from '../../../../nls.js';
import { isEqual } from '../../../../base/common/resources.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { registerSingleton, InstantiationType } from '../../../../platform/instantiation/common/extensions.js';
import { IWorkspaceContextService, WorkbenchState } from '../../../../platform/workspace/common/workspace.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { IWorkspaceEditingService } from '../../../services/workspaces/common/workspaceEditing.js';
import { IHostService } from '../../../services/host/browser/host.js';
import { ITerminalService, ITerminalGroupService } from '../../terminal/browser/terminal.js';
import { openSpecspliceTerminal } from './specspliceTerminal.js';
import { ISpecspliceProjectService, SpecspliceProjectService } from './specspliceProjectService.js';

export const ISpecspliceProjectWorkspaceService = createDecorator<SpecspliceProjectWorkspace>('specspliceProjectWorkspace');

/** Enter project folders through native workspace APIs, preserving multi-root workspaces and running terminals. */
export class SpecspliceProjectWorkspace {
	declare readonly _serviceBrand: undefined;
	constructor(
		@ISpecspliceProjectService private readonly project: SpecspliceProjectService,
		@IWorkspaceContextService private readonly context: IWorkspaceContextService,
		@IWorkspaceEditingService private readonly editing: IWorkspaceEditingService,
		@IHostService private readonly host: IHostService,
		@IStorageService private readonly storage: IStorageService,
		@ITerminalService private readonly terminals: ITerminalService,
		@ITerminalGroupService private readonly terminalGroups: ITerminalGroupService,
		@ICommandService private readonly commands: ICommandService,
		@INotificationService private readonly notifications: INotificationService
	) { }

	async align(showFiles = false): Promise<void> {
		const root = this.project.projectRoot;
		if (!root) { return; }
		this.storage.store('ordito.project.activeRoot', root.toString(), StorageScope.PROFILE, StorageTarget.MACHINE);
		const folders = this.context.getWorkspace().folders;
		if (folders.some(folder => isEqual(folder.uri, root))) { return; }
		if (folders.length > 1 || this.context.getWorkbenchState() === WorkbenchState.WORKSPACE) { await this.editing.addFolders([{ uri: root }], true); }
		else { this.project.prepareWorkspaceOpen(showFiles); await this.host.openWindow([{ folderUri: root }], { forceReuseWindow: true }); }
	}
	async files(): Promise<void> {
		await this.align(true);
		await this.commands.executeCommand('workbench.view.explorer');
		if (this.project.projectRoot) { await this.commands.executeCommand('revealInExplorer', this.project.projectRoot); }
	}
	async terminal(): Promise<void> {
		const root = this.project.projectRoot;
		if (!root) { this.notifications.info(localize('specsplice.terminal.noProject', "No Specsplice project is open. The terminal uses the current workspace directory.")); }
		await openSpecspliceTerminal(this.terminals, this.terminalGroups, { name: localize('specsplice.terminal.project', "Specsplice Project"), cwd: root });
	}
}
registerSingleton(ISpecspliceProjectWorkspaceService, SpecspliceProjectWorkspace, InstantiationType.Delayed);
for (const [id, title, method] of [
	['specsplice.openFiles', localize2('specsplice.files.command', "Specsplice: Open Project Files"), 'files'],
	['specsplice.openTerminal', localize2('specsplice.terminal.command', "Specsplice: New Project Terminal"), 'terminal']
] as const) {
	registerAction2(class extends Action2 {
		constructor() { super({ id, title, f1: true }); }
		async run(accessor: import('../../../../platform/instantiation/common/instantiation.js').ServicesAccessor): Promise<void> {
			const service = accessor.get(ISpecspliceProjectWorkspaceService), notifications = accessor.get(INotificationService);
			try { await service[method](); }
			catch (error) { notifications.error(specspliceErrorNotification(error, 'load')); }
		}
	});
}
