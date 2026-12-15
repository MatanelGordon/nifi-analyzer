import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { PROJECT_ROOT } from '../../src/config.js';
import type { Resources } from './cleanup.js';

const TSX = createRequire(import.meta.url).resolve('tsx');

export interface Program {
	readonly process: ChildProcessWithoutNullStreams;
	/** What it has written so far. */
	output(): string;
	errors(): string;
	readonly exit: Promise<number | null>;
}

/** Starts a source file as its own process, with only the given settings. */
export function startProgram(resources: Resources, file: string, options: { readonly root?: string; readonly args?: readonly string[]; readonly env?: Readonly<Record<string, string>> } = {}): Program {
	const child = spawn(process.execPath, ['--import', TSX, path.join(options.root ?? PROJECT_ROOT, file), ...options.args ?? []], {
		cwd: resources.tempDir(),
		env: { PATH: process.env.PATH, HOME: process.env.HOME, ...options.env },
	});
	let [output, errors] = ['', ''];
	child.stdout.on('data', (chunk: Buffer) => { output += chunk.toString(); });
	child.stderr.on('data', (chunk: Buffer) => { errors += chunk.toString(); });
	const exit = new Promise<number | null>(resolve => child.once('close', resolve));
	resources.defer(async () => {
		child.kill('SIGKILL');
		await exit;
	});
	return { process: child, output: () => output, errors: () => errors, exit };
}
