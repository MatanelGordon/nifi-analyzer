import { readdirSync } from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { endedEarly, runQuery, SqlError } from '../../src/analysis/sql.js';
import { useResources } from '../support/cleanup.js';
import { failureOf } from '../support/client.js';
import { rows, writeDatabase } from '../support/database.js';
import { aFlow, aProcessor } from '../support/models.js';

const resources = useResources('all');
const ENDLESS = 'WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n)';
let filePath = '';

beforeAll(() => {
	filePath = writeDatabase(path.join(resources.tempDir(), 'a.db'), store =>
		store.saveGroup(aFlow({ processors: ['a', 'b', 'c'].map(id => aProcessor({ id })) })));
});

describe('a query of a person or a model', () => {
	it('returns columns and rows', async () => {
		const result = await runQuery(filePath, 'SELECT id, run_duration AS ms, NULL AS empty FROM processors_info ORDER BY id;');
		expect(result).toMatchObject({ columns: ['id', 'ms', 'empty'], rows: [['a', 0, null], ['b', 0, null], ['c', 0, null]], truncated: false });
		expect(result.durationMs).toBeGreaterThanOrEqual(0);
	});

	it('keeps columns that have the same name apart', async () => {
		expect(await runQuery(filePath, 'SELECT 1 AS x, 2 AS x')).toMatchObject({ columns: ['x', 'x'], rows: [[1, 2]] });
	});

	it('cuts off a huge result and says so', async () => {
		const result = await runQuery(filePath, `${ENDLESS} SELECT i FROM n`, { maxRows: 5 });
		expect(result).toMatchObject({ rows: [[1], [2], [3], [4], [5]], truncated: true });
		expect((await runQuery(filePath, 'SELECT id FROM processors_info', { maxRows: 3 })).truncated).toBe(false);
	});

	it('shortens long text and describes binary data', async () => {
		const { rows: [row] } = await runQuery(filePath, "SELECT printf('%.*c', 100, 'x'), x'0102'", { maxCellLength: 10 });
		expect(row).toEqual([`${'x'.repeat(10)}…`, '(2 bytes)']);
	});

	it('explains a mistake in the words of SQLite', async () => {
		expect(await failureOf(runQuery(filePath, 'SELECT nme FROM processors_info'))).toMatchObject({ name: 'SqlError', message: 'no such column: nme' });
		expect(await failureOf(runQuery(filePath, '  '))).toBeInstanceOf(SqlError);
		expect(await failureOf(runQuery(`${filePath}.missing`, 'SELECT 1'))).toBeInstanceOf(SqlError);
	});
});

describe('a query cannot do harm', () => {
	it.each([
		"INSERT INTO processors_info (id) VALUES ('x')", 'DELETE FROM processors_info', "UPDATE processors_info SET name = 'x'", 'DROP TABLE processors_info',
		'CREATE TABLE x AS SELECT 1', "INSERT INTO analysis_info VALUES ('a', 'b') RETURNING *", 'PRAGMA user_version = 5',
		"ATTACH DATABASE '/tmp/nifi-analyzer-attached.db' AS other", "VACUUM INTO '/tmp/nifi-analyzer-copy.db'", 'BEGIN',
	])('by changing something: %s', async sql => {
		expect(await failureOf(runQuery(filePath, sql))).toBeInstanceOf(SqlError);
		expect(rows(filePath, 'SELECT COUNT(*) AS processors FROM processors_info')).toEqual([{ processors: 3 }]);
		expect(rows(filePath, 'PRAGMA user_version')).toEqual([{ user_version: 0 }]);
		expect(readdirSync('/tmp').filter(name => name.startsWith('nifi-analyzer-') && name.endsWith('.db'))).toEqual([]);
	});

	it('by hiding a second statement behind the first', async () => {
		expect((await failureOf(runQuery(filePath, 'SELECT 1; DELETE FROM processors_info'))).message).toContain('more than one statement');
	});

	it('by loading code or reading other files', async () => {
		expect(await failureOf(runQuery(filePath, "SELECT load_extension('/tmp/x')"))).toBeInstanceOf(SqlError);
		expect(await failureOf(runQuery(filePath, "SELECT readfile('/etc/hosts')"))).toBeInstanceOf(SqlError);
	});

	it('by never ending: it is stopped, and the program stays usable meanwhile', async () => {
		let ticks = 0;
		const timer = setInterval(() => { ticks++; }, 10);
		// Finds no row, so SQLite never hands control back.
		const error = await failureOf(runQuery(filePath, `${ENDLESS} SELECT i FROM n WHERE i < 0`, { timeoutMs: 400 }));
		clearInterval(timer);
		expect(error).toMatchObject({ name: 'SqlError', message: expect.stringContaining('was stopped') });
		expect(ticks).toBeGreaterThan(10);
	});

	it('by being sent many times: two run at once, the others wait, and leaving gives the place back', async () => {
		const leave = new AbortController();
		const endless = (signal: AbortSignal) => failureOf(runQuery(filePath, `${ENDLESS} SELECT i FROM n WHERE i < 0`, { signal }));
		const left = [1, 2, 3].map(() => endless(leave.signal));
		const last = runQuery(filePath, 'SELECT 1 AS one');
		expect(await Promise.race([last, new Promise(resolve => setTimeout(resolve, 300, 'waiting'))])).toBe('waiting');
		leave.abort();
		expect((await Promise.all(left)).map(error => error.message)).toEqual(Array(3).fill('The query was cancelled.'));
		expect(await last).toMatchObject({ rows: [[1]] });
	});

	it('by filling the memory', async () => {
		const sql = `${ENDLESS} SELECT printf('%.*c', 9000, 'x') || i FROM n`;
		expect((await failureOf(runQuery(filePath, sql, { maxRows: 1e9, maxCellLength: 1e9 }))).message).toContain('too much memory');
	}, 20_000);
});

describe('a query process that ends without an answer', () => {
	it.each([[null, 'SIGABRT'], [null, 'SIGKILL'], [134, null]] as const)('ran out of memory when it ends with %s %s', (code, signal) => {
		expect(endedEarly(code, signal)).toEqual(new SqlError('The query needed too much memory. Select fewer rows or columns.'));
	});

	it('says how it ended otherwise, as a fault of the program and not of the query', () => {
		const [crashed, signalled] = [endedEarly(1, null), endedEarly(null, 'SIGTERM')];
		expect([crashed.message, signalled.message]).toEqual([
			'The query process ended without an answer (exit code 1).', 'The query process ended without an answer (SIGTERM).',
		]);
		expect([crashed, signalled].some(error => error instanceof SqlError)).toBe(false);
	});
});
