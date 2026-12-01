import { type CancellationToken } from '../../../../base/common/cancellation.js';
import { type URI } from '../../../../base/common/uri.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { type IChatWidget } from '../../chat/browser/chat.js';
import { type CodeAiProgress } from '../common/codeBridge.js';
import { type DiagramExplorationBudget } from '../common/diagramExplorationBudget.js';
import { type SpecspliceDiagramBudgetFormOptions } from './specspliceDiagramBudgetForm.js';

export interface SpecspliceAiMessage { role: 'user' | 'assistant'; text: string }
export interface SpecspliceAiDialogOptions {
	onClose(): Promise<void>;
	resource?: URI;
	prompt?: string;
	send?(messages: SpecspliceAiMessage[], token: CancellationToken): Promise<string>;
}

export const ISpecspliceAiDialogService = createDecorator<ISpecspliceAiDialogService>('specspliceAiDialogService');
export interface ISpecspliceAiDialogService {
	readonly _serviceBrand: undefined;
	open(options: SpecspliceAiDialogOptions): Promise<IChatWidget | undefined>;
	close(): Promise<void>;
	editDiagramBudget(options: SpecspliceDiagramBudgetFormOptions): Promise<DiagramExplorationBudget | undefined>;
	updateProgress(message: string): void;
	updateConversation(event: CodeAiProgress): void;
}

