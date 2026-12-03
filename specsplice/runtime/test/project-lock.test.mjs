import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, stat, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { lock, managed } from '../projectStore.ts';

async function project(t) {
	const root = await realpath(await mkdtemp(join(tmpdir(), 'specsplice-project-lock-')));
	t.after(() => rm(root, { recursive: true, force: true }));
	return root;
}

test('project lock defaults to fail-fast; opted-in waits remain bounded, cancellable and never replay work', async t => {
	const root = await project(t);
	const path = join(root, '.ordito', 'code-project.lock');
	let executions = 0, waits = 0;
	const task = async () => { executions++; };
	await lock(root, async () => {
		await assert.rejects(lock(root, task), { code: 'ELOCKED' });
		await assert.rejects(lock(root, task, { waitMs: 20, onWait: () => waits++ }), /Another Specsplice operation still holds the project lock/i);
		const controller = new AbortController();
		await assert.rejects(lock(root, task, { waitMs: 10_000, signal: controller.signal, onWait: () => { waits++; controller.abort(); } }), { name: 'AbortError' });
		assert.deepEqual([executions, waits, (await stat(path)).isDirectory()], [0, 2, true]);
	});
	// The callback itself can fail with a similarly coded error. It must not be retried.
	const failure = Object.assign(new Error('callback failed'), { code: 'ELOCKED' });
	await assert.rejects(lock(root, async () => { executions++; throw failure; }, { waitMs: 5000 }), error => error === failure);
	assert.equal(executions, 1);
	await assert.rejects(stat(path), { code: 'ENOENT' });
});

test('an abandoned lock is reclaimed by the existing stale-lock policy after its heartbeat expires', { timeout: 10000 }, async t => {
	const root = await project(t);
	await managed(root);
	const path = join(root, '.ordito', 'code-project.lock');
	await mkdir(path);
	const stamp = new Date(Date.now() - 298_000);
	await utimes(path, stamp, stamp);
	let waits = 0;
	assert.equal(await lock(root, async () => 'acquired', { waitMs: 5000, onWait: () => waits++ }), 'acquired');
	assert.equal(waits, 1);
	await assert.rejects(stat(path), { code: 'ENOENT' });
});
