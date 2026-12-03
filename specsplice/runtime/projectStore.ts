import { randomUUID } from 'node:crypto';
import { mkdir, lstat, realpath, readdir, readFile, writeFile, rename, rm, chmod } from 'node:fs/promises';
import { join, basename, dirname } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import lockfile from 'proper-lockfile';
import { errorCode } from './errors.ts';
import { projectMetadataPath } from './projectPaths.ts';

export const snapshotId = (value: string): boolean => /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);

/** All source-changing services share the same project lock and canonical metadata namespace. */
export async function managed(root: string, name = 'imports'): Promise<string> {
	if (!['imports', 'reconciliation', 'diagram-imports', 'exploration', 'structural', 'worktrees'].includes(name) || await realpath(root) !== root) { throw new Error('Invalid managed project root'); }
	const metadata = await projectMetadataPath(root);
	const directory = join(metadata, name);
	for (const path of [metadata, directory]) {
		await mkdir(path, { recursive: true, mode: 0o700 });
		if ((await lstat(path)).isSymbolicLink() || await realpath(path) !== path) { throw new Error('Managed snapshot directory cannot be a symlink'); }
		// Older installations may have created these directories with a public umask.
		if (process.platform !== 'win32') { await chmod(path, 0o700); }
	}
	return directory;
}

export async function active(root: string): Promise<string | undefined> {
	try {
		const path = await projectMetadataPath(root, 'code-project.json');
		const info = await lstat(path);
		if (!info.isFile() || info.size > 4096) { throw new Error('Invalid code project pointer'); }
		const value = JSON.parse(await readFile(path, 'utf8')) as { version?: number; active?: string };
		if (value.version !== 1 || !snapshotId(value.active ?? '')) { throw new Error('Invalid code project pointer'); }
		return value.active;
	} catch (error) { if (errorCode(error) === 'ENOENT') { return undefined; } throw error; }
}

export async function atomicJson(path: string, value: object): Promise<void> {
	await atomicText(path, JSON.stringify(value, null, '\t') + '\n');
}

/** Atomically replace a private artifact using the caller's serialized contents. */
export async function atomicText(path: string, content: string): Promise<void> {
	const temporary = `${path}.${randomUUID()}.tmp`;
	try { await writeFile(temporary, content, { flag: 'wx', mode: 0o600 }); await rename(temporary, path); }
	finally { await rm(temporary, { force: true }); }
}

export async function activate(root: string, directory: string): Promise<void> {
	const metadata = await projectMetadataPath(root);
	if (!snapshotId(basename(directory)) || directory !== join(metadata, 'imports', basename(directory))) { throw new Error('Invalid snapshot activation'); }
	await atomicJson(join(metadata, 'code-project.json'), { version: 1, active: basename(directory) });
}


/** Wait only at opted-in acquisition boundaries; never replay work or bypass another writer. */
export async function lock<T>(root: string, task: () => Promise<T>, options: { waitMs?: number; signal?: AbortSignal; onWait?: () => void } = {}): Promise<T> {
	options.signal?.throwIfAborted();
	const metadata = dirname(await managed(root));
	const waitMs = options.waitMs ?? 0, deadline = performance.now() + waitMs;
	let release: () => Promise<void>, waiting = false;
	while (true) {
		options.signal?.throwIfAborted();
		try {
			release = await lockfile.lock(join(metadata, 'code-project.json'), { realpath: false, lockfilePath: join(metadata, 'code-project.lock'), stale: 300_000, update: 10_000, retries: 0 });
			break;
		} catch (error) {
			if (!waitMs || errorCode(error) !== 'ELOCKED') { throw error; }
			if (!waiting) { waiting = true; options.onWait?.(); }
			const remaining = deadline - performance.now();
			if (remaining <= 0) { throw new Error('Project is busy: another Specsplice operation still holds the project lock. Saved progress is retained. Try Continue Generation after the other operation has finished.', { cause: error }); }
			await delay(Math.min(500, remaining), undefined, { signal: options.signal });
		}
	}
	try { options.signal?.throwIfAborted(); return await task(); } finally { await release(); }
}

/** M5/M6 and the structural adapter share the lock and block each other's interrupted publications. */
export async function assertNoInterruptedStructuralPublication(root: string): Promise<void> {
	const directory = join(await managed(root, 'structural'), 'sessions');
	let entries: string[];
	try { if (await realpath(directory) !== directory) { throw new Error('Redirected structural journals'); } entries = await readdir(directory); }
	catch (error) { if (errorCode(error) === 'ENOENT') { return; } throw error; }
	for (const file of entries.filter(file => file.endsWith('.json'))) {
		if (!snapshotId(file.slice(0, -5))) { throw new Error('Invalid structural journal identity'); }
		const path = join(directory, file), info = await lstat(path);
		if (!info.isFile() || info.isSymbolicLink() || info.size > 16 * 1024 * 1024) { throw new Error('Invalid structural publication journal'); }
		const value = JSON.parse(await readFile(path, 'utf8')) as { version?: number; root?: string; id?: string; status?: string };
		if (value.version !== 1 || value.root !== root || value.id !== file.slice(0, -5)) { throw new Error('Inconsistent structural journal identity'); }
		if (value.status === 'publishing' || value.status === 'undoing') { throw new Error('Interrupted structural publication requires recovery before Sync or implementation'); }
	}
}
