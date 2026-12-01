import { buildRuntime } from '../runtime/runtimeSource.ts';

await buildRuntime({
	source: new URL('../../src/vs/workbench/contrib/specsplice/common/modelMessaging.ts', import.meta.url),
	output: new URL('../../src/vs/workbench/contrib/specsplice/common/messagingRuntime.generated.ts', import.meta.url),
	names: ['validateMessageEnvelope', 'simulateMessaging'],
	exportName: 'messagingInterpreterSource',
	generator: 'build-messaging-runtime.mjs'
});
