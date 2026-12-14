import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import type { SqlResult } from '../shared/api.js';

export interface SqlLimits { readonly maxRows?: number; readonly timeoutMs?: number; readonly maxCellLength?: number }

/** The person's query is wrong, as opposed to something breaking. */
export class SqlError extends Error {
	override readonly name = 'SqlError';
}

const DEFAULTS = { maxRows: 1000, timeoutMs: 20_000, maxCellLength: 10_000 };
const MAX_MEMORY_MB = 512;
const QUERY_PROCESS = fileURLToPath(new URL('./sql-process.mjs', import.meta.url));

/**
 * Runs one read-only query in its own process.
 *
 * SQLite does not return to JavaScript until a query produces a row, so neither a timer nor
 * ending a worker thread can stop a runaway query. Killing a process can.
 */
export async function runQuery(filePath: string, sql: string, limits: SqlLimits = {}): Promise<SqlResult> {
	const { timeoutMs, ...request } = { ...DEFAULTS, ...limits };
	if (!sql.trim()) throw new SqlError('Enter a query.');

	const startedAt = performance.now();
	const child = fork(QUERY_PROCESS, [], { execArgv: [`--max-old-space-size=${MAX_MEMORY_MB}`], stdio: 'ignore', serialization: 'advanced' });
	try {
		const answer = await new Promise<Answer>((resolve, reject) => {
			const timer = setTimeout(
				() => reject(new SqlError(`The query was stopped after ${Math.round(timeoutMs / 1000)} seconds. Add a WHERE or a LIMIT.`)),
				timeoutMs
			);
			const settle = (action: () => void) => (): void => { clearTimeout(timer); action(); };
			child.once('message', message => settle(() => resolve(message as Answer))());
			child.once('error', error => settle(() => reject(error))());
			child.once('exit', settle(() => reject(new SqlError('The query needed too much memory. Select fewer rows or columns.'))));
			child.send({ filePath, sql, ...request });
		});
		if (!answer.ok) throw new SqlError(answer.error);
		return { ...answer.result, durationMs: Math.round(performance.now() - startedAt) };
	} finally {
		child.kill('SIGKILL');
	}
}

type Answer =
	| { readonly ok: true; readonly result: Omit<SqlResult, 'durationMs'> }
	| { readonly ok: false; readonly error: string };
