import { statfsSync, statSync } from 'node:fs';
import path from 'node:path';
import { createNiFiClient, type NiFiClientOptions } from '../nifi/client.js';
import type { AnalysisReport, AnalysisRequest, AnalysisSummary, TableInfo } from '../shared/api.js';
import { collect, type CollectProgress } from './collect.js';
import { readReport, readTables } from './report.js';
import { createStore } from './store.js';

export interface AnalysisTask {
	readonly connection: NiFiClientOptions;
	readonly request: AnalysisRequest;
	readonly filePath: string;
}

export interface AnalysisResult {
	readonly summary: AnalysisSummary;
	readonly report: AnalysisReport;
	readonly tables: readonly TableInfo[];
	readonly sizeBytes: number;
}

/** Writes the database and reads the report from it. Leaves the file behind when it fails. */
export type AnalysisRunner = (task: AnalysisTask, progress: CollectProgress, signal: AbortSignal) => Promise<AnalysisResult>;

/** Below this the system and other programs get into trouble. */
const MIN_FREE_BYTES = 512 * 1024 * 1024;
/** The indexes are created last and take up to this share of what was collected. */
const INDEX_SHARE = 0.5;

export const analyze: AnalysisRunner = async ({ connection, request, filePath }, progress, signal) => {
	const store = createStore(filePath);
	let summary: AnalysisSummary;
	try {
		summary = await collect(createNiFiClient(connection), store, {
			groupId: request.groupId,
			provenance: { maxEventsPerProcessor: request.provenanceEvents, sinceHours: request.provenanceHours },
			hasRoom: () => hasRoom(filePath),
			signal,
		}, progress);
		store.finish();
	} catch (error) {
		store.abandon();
		throw error;
	}
	return { summary, report: readReport(filePath), tables: readTables(filePath), sizeBytes: statSync(filePath).size };
};

function hasRoom(filePath: string): boolean {
	const { bavail, bsize } = statfsSync(path.dirname(filePath));
	return bavail * bsize > MIN_FREE_BYTES + statSync(filePath).size * INDEX_SHARE;
}
