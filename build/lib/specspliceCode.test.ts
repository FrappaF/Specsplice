import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isSpecspliceCodeInput } from './specspliceCode.ts';

test('Specsplice watcher covers native bundle inputs without watching generated outputs or dependencies', () => {
	for (const input of ['specsplice/ai/implementation.ts', 'specsplice/code-import/languages.ts', 'specsplice/runtime/nativeHost.ts', 'specsplice/ai/diagram-mcp.mjs', 'specsplice/scripts/build-code-import.mjs', 'specsplice/scripts/source-loader.mjs', 'specsplice/runtime/package-lock.json', 'src/vs/workbench/contrib/specsplice/common/modelStates.ts']) {
		assert.ok(isSpecspliceCodeInput(input), input);
		assert.ok(isSpecspliceCodeInput(input.replaceAll('/', '\\')), input);
	}
	for (const input of ['specsplice/ai/test/collaboration.test.ts', 'specsplice/runtime/node_modules/ajv/index.js', 'out/vs/workbench/contrib/specsplice/node/specspliceCodeEngine.js', 'specsplice/docs/design.md', 'src/vs/workbench/contrib/specsplice/browser/specspliceProjectService.ts']) { assert.ok(!isSpecspliceCodeInput(input), input); }
});
