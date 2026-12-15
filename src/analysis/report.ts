import Database from 'better-sqlite3';
import type { AnalysisReport, IssueRow, StatusPoint, TableInfo } from '../shared/api.js';
import { readFindings, readProcessorRows, readQueueRows } from './findings.js';
import { TOTAL_NODE_ID } from './store.js';

/** More than any flow has in practice, so that only a runaway one is cut off. */
const MAX_ROWS = 5000;

function read<T>(filePath: string, work: (db: Database.Database) => T): T {
	const db = new Database(filePath, { readonly: true, fileMustExist: true });
	try {
		return work(db);
	} finally {
		db.close();
	}
}

export function readReport(filePath: string): AnalysisReport {
	return read(filePath, db => ({
		info: Object.fromEntries(db.prepare<[], { key: string; value: string | null }>('SELECT key, value FROM analysis_info').all().map(row => [row.key, row.value])),
		findings: readFindings(db),
		processors: readProcessorRows(db, MAX_ROWS),
		queues: readQueueRows(db, MAX_ROWS),
		totals: {
			processors: countRows(db, 'processors_info'),
			queues: countRows(db, 'connections_info'),
		},
		issues: db.prepare<[number], IssueRow>('SELECT step, component_name AS component, message FROM collection_issues ORDER BY id LIMIT ?').all(MAX_ROWS),
	}));
}

export function readHistory(filePath: string, processorId: string): StatusPoint[] {
	return read(filePath, db => db.prepare<[string, string], StatusPoint>(`
		SELECT timestamp, average_lineage_duration AS averageLineageMs, bytes_written AS bytesWritten, output_count AS outputCount,
			bytes_transferred AS bytesTransferred, flow_files_removed AS flowFilesRemoved, bytes_read AS bytesRead,
			task_nanos AS taskNanos, average_task_nanos AS averageTaskNanos, output_bytes AS outputBytes, task_count AS taskCount,
			input_bytes AS inputBytes, task_millis AS taskMillis, input_count AS inputCount
		FROM processors_status_history WHERE processor_id = ? AND node_id = ? ORDER BY timestamp`).all(processorId, TOTAL_NODE_ID));
}

export function readTables(filePath: string): TableInfo[] {
	return read(filePath, db => {
		const names = db.prepare<[], { name: string }>(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY rowid`).all();
		return names.map(({ name }) => ({
			name,
			rows: countRows(db, name),
			columns: db.prepare<[string], { name: string; type: string }>('SELECT name, type FROM pragma_table_info(?)').all(name),
		}));
	});
}

function countRows(db: Database.Database, table: string): number {
	return db.prepare<[], { rows: number }>(`SELECT COUNT(*) AS rows FROM "${table}"`).get()?.rows ?? 0;
}
