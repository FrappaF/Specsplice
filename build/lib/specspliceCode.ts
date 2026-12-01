import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';

/** Inputs bundled into the native Specsplice engine (tests, output and dependencies are excluded). */
export function isSpecspliceCodeInput(relativePath: string): boolean {
	const file = relativePath.replaceAll('\\', '/');
	return /^src\/vs\/workbench\/contrib\/specsplice\/common\/.*\.ts$/.test(file)
		|| /^specsplice\/scripts\/(build-code-import|source-loader)\.mjs$/.test(file)
		|| /^specsplice\/(ai|code-import|runtime)\//.test(file) && !/(^|\/)(node_modules|test)(\/|$)/.test(file) && /\.(ts|mjs|json)$/.test(file);
}

export const specspliceCodeWatchInputs = ['specsplice/{ai,code-import,runtime}/**/*.{ts,mjs,json}', 'specsplice/scripts/{build-code-import,source-loader}.mjs', '!specsplice/**/node_modules/**', '!specsplice/**/test/**'];

/** Ships the same self-contained deterministic engine in development and desktop distributions. */
export async function buildSpecspliceCode(out = 'out'): Promise<void> {
	const root = path.resolve(import.meta.dirname, '../..');
	await promisify(execFile)(process.execPath, [path.join(root, 'specsplice/scripts/build-code-import.mjs'), out], { cwd: root });
}
