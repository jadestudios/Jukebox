import { spawn } from 'node:child_process';
import { failure, type Engine, type EngineHooks } from './engine.js';

/** Runs an installed FFmpeg as a separate process. */
export function startNative(command: string, args: readonly string[], { push, finish }: EngineHooks): Engine {
	const child = spawn(command, [...args, 'pipe:1'], { windowsHide: true });
	const { stdin, stdout, stderr } = child;
	let killed = false;
	let log = '';
	const settle = (error?: Error) => {
		if (killed) return;
		killed = true;
		finish(error);
	};
	stdout.on('data', (chunk: Buffer) => {
		if (!killed && !push(chunk)) stdout.pause();
	});
	stdout.on('error', settle);
	// FFmpeg closes stdin as soon as it has everything it needs, so a broken pipe is not a failure
	stdin.on('error', (error: NodeJS.ErrnoException) => {
		if (error.code !== 'EPIPE' && error.code !== 'EOF' && error.code !== 'ECONNRESET') settle(error);
	});
	stderr.setEncoding('utf8').on('data', (text: string) => {
		if (log.length < 4_000) log += text;
	});
	child.on('error', settle);
	child.on('close', (code) => settle(code === 0 ? undefined : failure(log.split('\n'), `exit code ${code}`)));
	return {
		write(chunk, done) {
			if (stdin.writable) stdin.write(chunk, () => done());
			else done();
		},
		end: () => void stdin.end(),
		resume: () => void stdout.resume(),
		kill() {
			killed = true;
			child.kill('SIGKILL');
		},
	};
}
