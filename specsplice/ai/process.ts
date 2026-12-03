import { spawn } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';

const timeoutMessages = {
	startup: 'The provider CLI did not start responding. Check the connection and selected model in AI Settings, then retry.',
	idle: 'The provider stopped responding before completing the request. Check the connection and retry; completed drafts are retained.',
	deadline: 'Operation timed out'
};

export class ProcessTimeoutError extends Error {
	readonly reason: keyof typeof timeoutMessages;

	constructor(reason: keyof typeof timeoutMessages) {
		super(timeoutMessages[reason]);
		this.reason = reason;
	}
}

/** A parent node:test worker marker must not suppress a separately reviewed test run. */
export function nodeTestEnvironment(): NodeJS.ProcessEnv {
	const environment: NodeJS.ProcessEnv = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };
	delete environment.NODE_TEST_CONTEXT;
	return environment;
}

/** Argument vectors only; bounded output, deadline and process-group cancellation. */
export async function runProcess(executable: string, args: string[], cwd: string, options: { input?: string; signal?: AbortSignal; timeoutMs?: number; maxBytes?: number; env?: NodeJS.ProcessEnv; gracefulShutdownMs?: number; onOutput?: (text: string, stream: 'stdout' | 'stderr') => void; startupTimeoutMs?: number; idleTimeoutMs?: number } = {}) {
	options.signal?.throwIfAborted();
	return new Promise<{ code: number; stdout: string; stderr: string }>((resolve, reject) => {
		// Checks inside the external desktop runner stay in its group so cancellation also kills descendants.
		const ownGroup = process.platform !== 'win32' && process.env.SPECSPLICE_TRUSTED_NODE_CHILD !== '1';
		const child = spawn(executable, args, { cwd, env: options.env ?? process.env, shell: false, windowsHide: true, detached: ownGroup, stdio: ['pipe', 'pipe', 'pipe'] });
		let stdout = '', stderr = '', bytes = 0;
		const decoders = { stdout: new StringDecoder('utf8'), stderr: new StringDecoder('utf8') };
		let failure: Error | undefined;
		let stopping = false;
		let shutdownTimer: ReturnType<typeof setTimeout> | undefined;
		let idleTimer: ReturnType<typeof setTimeout> | undefined;
		let closed: { code: number | null } | undefined;
		const sendSignal = (signal: NodeJS.Signals) => { try { if (ownGroup && child.pid) { process.kill(-child.pid, signal); } else { child.kill(signal); } } catch { /* already exited */ } };
		const groupAlive = () => {
			if (!ownGroup || !child.pid) { return false; }
			try { process.kill(-child.pid, 0); return true; } catch { return false; }
		};
		const complete = (code: number | null) => {
			if (shutdownTimer) { clearTimeout(shutdownTimer); }
			stdout += decoders.stdout.end(); stderr += decoders.stderr.end();
			if (failure) { reject(failure); } else { resolve({ code: code ?? -1, stdout, stderr }); }
		};
		const stop = (error: Error) => {
			failure ??= error;
			if (stopping) { return; }
			stopping = true;
			if (options.gracefulShutdownMs) {
				// Let tool subprocesses cancel and release project locks as well as the CLI.
				sendSignal('SIGTERM');
				shutdownTimer = setTimeout(() => {
					shutdownTimer = undefined;
					sendSignal('SIGKILL');
					if (closed) { complete(closed.code); }
				}, options.gracefulShutdownMs);
			} else { sendSignal('SIGKILL'); }
		};
		const cancel = () => stop(new Error('Operation cancelled'));
		const timer = setTimeout(() => stop(new ProcessTimeoutError('deadline')), options.timeoutMs ?? 120000);
		const startup = options.startupTimeoutMs ? setTimeout(() => stop(new ProcessTimeoutError('startup')), options.startupTimeoutMs) : undefined;
		const resetIdle = () => {
			if (idleTimer) { clearTimeout(idleTimer); }
			if (options.idleTimeoutMs && !failure) { idleTimer = setTimeout(() => stop(new ProcessTimeoutError('idle')), options.idleTimeoutMs); }
		};
		if (!startup) { resetIdle(); }
		options.signal?.addEventListener('abort', cancel, { once: true });
		const append = (chunk: Buffer, target: 'stdout' | 'stderr') => {
			bytes += chunk.length;
			if (bytes > (options.maxBytes ?? 2 * 1024 * 1024)) { stop(new Error('Process output exceeds limit')); return; }
			const text = decoders[target].write(chunk);
			if (target === 'stdout') { if (startup) { clearTimeout(startup); } if (text) { resetIdle(); } stdout += text; } else { stderr += text; }
			options.onOutput?.(text, target);
		};
		child.stdout.on('data', chunk => append(chunk, 'stdout'));
		child.stderr.on('data', chunk => append(chunk, 'stderr'));
		child.stdin.on('error', () => { /* close/error is reported below */ });
		child.on('error', () => { failure ??= new Error('Executable is unavailable or could not be started'); });
		child.on('close', code => {
			clearTimeout(timer); if (startup) { clearTimeout(startup); } if (idleTimer) { clearTimeout(idleTimer); } options.signal?.removeEventListener('abort', cancel);
			// A tool may have its own stdio pipes and outlive the CLI leader. Do
			// not cancel the hard-shutdown timer while the process group survives.
			if (shutdownTimer && groupAlive()) { closed = { code }; return; }
			complete(code);
		});
		if (options.signal?.aborted) { cancel(); }
		child.stdin.end(options.input ?? '');
	});
}
