import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { IWorkbenchEnvironmentService } from '../../../services/environment/common/environmentService.js';
import { SpecspliceInput } from './specspliceInput.js';
import { ISpecspliceProjectService, SpecspliceProjectService } from './specspliceProjectService.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';

export class SpecspliceStartup {
	static readonly ID = 'workbench.contrib.specspliceStartup';
	constructor(
		@IEditorService editorService: IEditorService,
		@IConfigurationService configurationService: IConfigurationService,
		@IWorkbenchEnvironmentService environmentService: IWorkbenchEnvironmentService,
		@ISpecspliceProjectService project: SpecspliceProjectService,
		@ICommandService commands: ICommandService
	) {
		const explicitFiles = environmentService.filesToOpenOrCreate?.length || environmentService.filesToDiff?.length || environmentService.filesToMerge?.length;
		// A restored model may already be behind a resumed review; startup must preserve that editor's focus.
		const restored = editorService.editors.some(editor => editor instanceof SpecspliceInput);
		const startupEditor = configurationService.getValue('workbench.startupEditor');
		if (!environmentService.skipWelcome && !explicitFiles && !restored && (startupEditor === 'specspliceHome' || startupEditor === 'orditoHome' || startupEditor === 'adeHome')) {
			void editorService.openEditor({ resource: SpecspliceInput.RESOURCE, options: { pinned: true, revealIfOpened: true } });
		}
		void this.restoreWorkspaceFiles(project, commands);
	}

	private async restoreWorkspaceFiles(project: SpecspliceProjectService, commands: ICommandService): Promise<void> {
		await project.restore();
		if (project.takeWorkspaceFilesRequest()) {
			await commands.executeCommand('workbench.view.explorer');
			if (project.projectRoot) { await commands.executeCommand('revealInExplorer', project.projectRoot); }
		}
	}
}
