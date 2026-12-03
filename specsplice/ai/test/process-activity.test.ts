import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tmpdir } from 'node:os';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { ProcessTimeoutError, runProcess } from '../process.ts';

test('stdout activity renews the idle deadline while cancellation still stops the process', { timeout: 5000 }, async t => {
	t.mock.timers.enable({ apis: ['setTimeout'] });
	const controller = new AbortController(); t.after(() => controller.abort());
	let next: (() => void) | undefined;
	const output = () => new Promise<void>(resolve => { next = resolve; });
	const ready = output();
	const pending = runProcess(process.execPath, ['-e', 'console.log("ready"); setInterval(() => console.log("active"), 10);'], tmpdir(), { signal: controller.signal, idleTimeoutMs: 100, timeoutMs: 1000, onOutput: (_text, stream) => { if (stream === 'stdout') { next?.(); next = undefined; } } });
	const stopped = assert.rejects(pending, /cancelled/);
	await ready;
	for (let index = 0; index < 4; index++) { const activity = output(); t.mock.timers.tick(90); await activity; }
	controller.abort(); await stopped;
});

test('stderr alone cannot keep an unresponsive provider alive', { timeout: 5000 }, async t => {
	t.mock.timers.enable({ apis: ['setTimeout'] });
	let ready: () => void;
	const started = new Promise<void>(resolve => { ready = resolve; });
	const controller = new AbortController(); t.after(() => controller.abort());
	let nextStderr: (() => void) | undefined;
	const pending = runProcess(process.execPath, ['-e', 'console.log("ready"); setInterval(() => console.error("noise"), 10);'], tmpdir(), { signal: controller.signal, idleTimeoutMs: 100, timeoutMs: 1000, onOutput: (_text, stream) => { if (stream === 'stdout') { ready(); } else { nextStderr?.(); nextStderr = undefined; } } });
	const stopped = assert.rejects(pending, error => error instanceof ProcessTimeoutError && error.reason === 'idle' && /provider stopped responding/.test(error.message));
	await started; t.mock.timers.tick(90);
	await new Promise<void>(resolve => { nextStderr = resolve; });
	t.mock.timers.tick(11); await stopped;
});

test('continuous output does not bypass the total time limit', { timeout: 5000 }, async t => {
	t.mock.timers.enable({ apis: ['setTimeout'] });
	let ready: () => void;
	const started = new Promise<void>(resolve => { ready = resolve; });
	const controller = new AbortController(); t.after(() => controller.abort());
	const pending = runProcess(process.execPath, ['-e', 'console.log("ready"); setInterval(() => console.log("active"), 10);'], tmpdir(), { signal: controller.signal, idleTimeoutMs: 1000, timeoutMs: 100, onOutput: () => ready() });
	const stopped = assert.rejects(pending, error => error instanceof ProcessTimeoutError && error.reason === 'deadline' && error.message === 'Operation timed out');
	await started; t.mock.timers.tick(101); await stopped;
});

test('graceful cancellation continues to drain and terminate tool descendants after the CLI exits', { timeout: 10000, skip: process.platform === 'win32' || process.env.SPECSPLICE_TRUSTED_NODE_CHILD === '1' }, async t => {
	const directory = await mkdtemp(join(tmpdir(), 'specsplice-process-shutdown-'));
	const readyPath = join(directory, 'ready'), stubbornPath = join(directory, 'stubborn'), releasedPath = join(directory, 'released');
	const ownGroup = new AbortController();
	let descendantPids: number[] = [];
	let processSettled: Promise<void> | undefined;
	t.after(async () => {
		ownGroup.abort();
		for (const pid of descendantPids) { try { process.kill(pid, 'SIGKILL'); } catch { /* already exited */ } }
		await processSettled;
		await rm(directory, { recursive: true, force: true });
	});
	const cooperative = `const fs=require('node:fs'); process.on('SIGTERM',()=>setTimeout(()=>{fs.writeFileSync(${JSON.stringify(releasedPath)},'released'); process.exit(0);},100)); fs.writeFileSync(${JSON.stringify(readyPath)},String(process.pid)); setInterval(()=>{},1000);`;
	const stubborn = `const fs=require('node:fs'); process.on('SIGTERM',()=>{}); let tick=0; const write=()=>fs.writeFileSync(${JSON.stringify(stubbornPath)},String(++tick)); write(); setInterval(write,20);`;
	const leader = `const {spawn}=require('node:child_process'); const fs=require('node:fs'); process.on('SIGTERM',()=>process.exit(0)); const tools=[${JSON.stringify(cooperative)},${JSON.stringify(stubborn)}].map(script=>spawn(process.execPath,['-e',script],{stdio:'ignore'})); for(const tool of tools){tool.unref();} const watch=setInterval(()=>{if(fs.existsSync(${JSON.stringify(readyPath)})&&fs.existsSync(${JSON.stringify(stubbornPath)})){clearInterval(watch);console.log(JSON.stringify(tools.map(tool=>tool.pid)));}},10); setInterval(()=>{},1000);`;
	let resolveReady: () => void;
	const ready = new Promise<void>(resolve => { resolveReady = resolve; });
	let output = '';
	const pending = runProcess(process.execPath, ['-e', leader], directory, { signal: ownGroup.signal, timeoutMs: 8000, gracefulShutdownMs: 500, onOutput(text, stream) {
		if (stream !== 'stdout') { return; }
		output += text;
		if (output.includes('\n')) { descendantPids = JSON.parse(output); resolveReady(); }
	} });
	processSettled = pending.then(() => {}, () => {});
	const cancelled = assert.rejects(pending, /cancelled/);
	await ready;
	ownGroup.abort();
	await cancelled;
	assert.equal(await readFile(releasedPath, 'utf8'), 'released', 'the cooperative tool had time to release its resources');
	const lastHeartbeat = await readFile(stubbornPath, 'utf8');
	await delay(150);
	assert.equal(await readFile(stubbornPath, 'utf8'), lastHeartbeat, 'a non-cooperative tool was terminated even though the CLI exited before grace expired');
});
