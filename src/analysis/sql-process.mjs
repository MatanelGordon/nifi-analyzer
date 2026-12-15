// Runs one query and exits. Plain JavaScript, so it starts the same way in development and
// production, without a TypeScript loader.
import Database from 'better-sqlite3';

function cell(value, maxCellLength) {
	if (typeof value === 'bigint') return value.toString();
	if (Buffer.isBuffer(value)) return `(${value.length} bytes)`;
	if (typeof value === 'string' && value.length > maxCellLength) return `${value.slice(0, maxCellLength)}…`;
	return value;
}

function run({ filePath, sql, maxRows, maxCellLength }) {
	const db = new Database(filePath, { readonly: true, fileMustExist: true });
	try {
		const statement = db.prepare(sql);
		// ATTACH, PRAGMA writes, INSERT and so on do not return rows.
		if (!statement.reader) throw new Error('Only queries that return rows are allowed, such as SELECT.');
		const columns = statement.columns().map(column => column.name);
		const rows = [];
		let truncated = false;
		for (const row of statement.raw().iterate()) {
			if (rows.length >= maxRows) {
				truncated = true;
				break;
			}
			rows.push(row.map(value => cell(value, maxCellLength)));
		}
		return { columns, rows, truncated };
	} finally {
		db.close();
	}
}

process.once('message', request => {
	let answer;
	try {
		answer = { ok: true, result: run(request) };
	} catch (error) {
		answer = { ok: false, error: error instanceof Error ? error.message : String(error) };
	}
	process.send(answer, () => process.exit(0));
});
