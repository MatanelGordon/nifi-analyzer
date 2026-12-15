import { fork, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createLimiter } from '../nifi/limiter.js';
import type { SqlResult } from '../shared/api.js';

export interface SqlLimits { readonly maxRows?: number; readonly timeoutMs?: number; readonly maxCellLength?: number; readonly signal?: AbortSignal }

/** The person's query is wrong, as opposed to something breaking. */
export class SqlError extends Error {
	override readonly name = 'SqlError';
}

const DEFAULTS = { maxRows: 1000, timeoutMs: 20_000, maxCellLength: 10_000 };
const MAX_MEMORY_MB = 512;
/** Each one can keep a processor core busy. */
const MAX_PARALLEL_QUERIES = 2;
const QUERY_PROCESS = fileURLToPath(new URL('./sql-process.mjs', import.meta.url));

/**
 * Runs one read-only query in its own process.
 *
 * SQLite does not return to JavaScript until a query produces a row, so neither a timer nor
 * ending a worker thread can stop a runaway query. Killing a process can.
 */
export async function runQuery(filePath: string, sql: string, { signal, ...limits }: SqlLimits = {}): Promise<SqlResult> {
	if (!sql.trim()) throw new SqlError('Enter a query.');
	return limit(() => runInProcess(filePath, sql, { ...DEFAULTS, ...limits }, signal));
}

const limit = createLimiter(MAX_PARALLEL_QUERIES);
const running = new Set<ChildProcess>();
// A process inside a long query does not notice that the server has gone.
process.once('exit', () => running.forEach(child => child.kill('SIGKILL')));

async function runInProcess(filePath: string, sql: string, { timeoutMs, ...request }: typeof DEFAULTS, signal: AbortSignal | undefined): Promise<SqlResult> {
	if (signal?.aborted) throw new SqlError('The query was cancelled.');
	const startedAt = performance.now();
	const child = fork(QUERY_PROCESS, [], { execArgv: [`--max-old-space-size=${MAX_MEMORY_MB}`], stdio: 'ignore', serialization: 'advanced' });
	running.add(child);
	try {
		const answer = await new Promise<Answer>((resolve, reject) => {
			const timer = setTimeout(
				() => reject(new SqlError(`The query was stopped after ${Math.round(timeoutMs / 1000)} seconds. Add a WHERE or a LIMIT.`)),
				timeoutMs
			);
			const settle = (action: () => void) => (): void => { clearTimeout(timer); action(); };
			child.once('message', message => settle(() => resolve(message as Answer))());
			// Stays in place: killing a process that never started reports another error.
			child.on('error', error => settle(() => reject(error))());
			signal?.addEventListener('abort', settle(() => reject(new SqlError('The query was cancelled.'))), { once: true });
			// “close” comes after the channel has delivered the answer, “exit” can come before it.
			child.once('close', (code, exitSignal) => settle(() => reject(endedEarly(code, exitSignal)))());
			// When the process ends before it has read this, “close” tells what happened.
			child.send({ filePath, sql, ...request }, () => undefined);
		});
		if (!answer.ok) throw new SqlError(answer.error);
		return { ...answer.result, durationMs: Math.round(performance.now() - startedAt) };
	} finally {
		child.kill('SIGKILL');
		running.delete(child);
	}
}

/** Node aborts when the heap is full; the system kills a process that takes too much. */
const OUT_OF_MEMORY_SIGNALS = new Set(['SIGABRT', 'SIGKILL']);
const OUT_OF_MEMORY_EXIT_CODE = 134;

export function endedEarly(code: number | null, signal: NodeJS.Signals | null): Error {
	if ((signal !== null && OUT_OF_MEMORY_SIGNALS.has(signal)) || code === OUT_OF_MEMORY_EXIT_CODE) {
		return new SqlError('The query needed too much memory. Select fewer rows or columns.');
	}
	return new Error(`The query process ended without an answer (${signal ?? `exit code ${code}`}).`);
}

type Answer =
	| { readonly ok: true; readonly result: Omit<SqlResult, 'durationMs'> }
	| { readonly ok: false; readonly error: string };
