import { buildRuntime } from '../runtime/runtimeSource.ts';

await buildRuntime({
	source: new URL('../../src/vs/workbench/contrib/specsplice/common/modelInteractions.ts', import.meta.url),
	output: new URL('../../src/vs/workbench/contrib/specsplice/common/interactionRuntime.generated.ts', import.meta.url),
	names: ['InteractionFailure', 'fail', 'valuesFor', 'assertFields', 'operationScope', 'executeInteractionProgram'],
	exportName: 'interactionInterpreterSource',
	generator: 'build-interaction-runtime.mjs'
});
