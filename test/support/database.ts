import Database from 'better-sqlite3';
import { createStore, type AnalysisStore } from '../../src/analysis/store.js';

/** Fills a database through the app's own store and closes it. */
export function writeDatabase(filePath: string, fill: (store: AnalysisStore) => void): string {
	const store = createStore(filePath);
	fill(store);
	store.finish();
	return filePath;
}

export function rows<T = Record<string, unknown>>(filePath: string, sql: string): T[] {
	return inDatabase(filePath, db => db.prepare<[], T>(sql).all());
}

export function inDatabase<T>(filePath: string, work: (db: Database.Database) => T): T {
	const db = new Database(filePath, { readonly: true, fileMustExist: true });
	try {
		return work(db);
	} finally {
		db.close();
	}
}
