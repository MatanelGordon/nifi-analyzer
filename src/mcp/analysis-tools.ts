import { z } from 'zod';
import { runQuery, SqlError } from '../analysis/sql.js';
import { findComponent } from '../changes/resolve.js';
import { componentReference } from '../changes/steps.js';
import { MAX_PROVENANCE_EVENTS } from '../config.js';
import type { AnalysisInfo, TableInfo } from '../shared/api.js';
import { answer, READ_ONLY, type McpContext, type RegisterTools } from './context.js';
import { report, sqlTable } from './format.js';

/** Below the one minute after which many AI clients give up on a call. */
const WAIT_FOR_ANALYSIS_MS = 45_000;
const MAX_ROWS_FOR_MODEL = 200;

const analysisId = z.uuid().optional().describe('The latest completed analysis when left out.');

export const registerAnalysisTools: RegisterTools = (server, context) => {
	const { client, jobs, owner } = context;

	server.registerTool('nifi_analyze', {
		title: 'Analyse a process group',
		description: 'Looks for problems under a process group at every level: blocked queues and what causes them, overloaded processors, errors, invalid settings, uneven nodes. Start here for "why is it slow" or "what is wrong". Only reads from NiFi.',
		inputSchema: {
			group: componentReference.default('root'),
			provenance_events: z.number().int().min(0).max(MAX_PROVENANCE_EVENTS).default(0).describe('Also collect this many provenance events per processor, to query them with nifi_query. Slow on large flows, so only when needed.'),
			hours: z.number().positive().max(24 * 365).optional().describe('Only collect provenance from the last hours.'),
		},
		annotations: READ_ONLY,
	}, input => answer(async () => {
		const group = await findComponent(client, input.group, ['PROCESS_GROUP']);
		const { id } = jobs.start(owner, client, { groupId: group.id, provenanceEvents: input.provenance_events, provenanceHours: input.hours });
		return waitForAnalysis(context, id);
	}));

	server.registerTool('nifi_analysis_result', {
		title: 'Result of an analysis',
		description: 'Findings of an analysis, or its progress while it runs.',
		inputSchema: { analysis_id: analysisId },
		annotations: READ_ONLY,
	}, ({ analysis_id }) => answer(async () => waitForAnalysis(context, analysis_id ?? latest(context).id)));

	server.registerTool('nifi_query', {
		title: 'Query an analysis with SQL',
		description: 'Runs one read-only SQLite SELECT on the data of an analysis. Call nifi_query_help first to see the tables. Times are Unix milliseconds. In processors_status_history use node_id = \'TOTAL\' for the whole cluster.',
		inputSchema: { sql: z.string().min(1).max(20_000), analysis_id: analysisId },
		annotations: READ_ONLY,
	}, ({ sql, analysis_id }) => answer(async () =>
		sqlTable(await runQuery(databaseOf(context, analysis_id), sql, { maxRows: MAX_ROWS_FOR_MODEL, maxCellLength: 500 }))));

	server.registerTool('nifi_query_help', {
		title: 'Tables for nifi_query',
		description: 'Tables and columns of an analysis with their row counts. Set full to true for the meaning of each column and example queries.',
		inputSchema: { full: z.boolean().default(false), analysis_id: analysisId },
		annotations: READ_ONLY,
	}, ({ full, analysis_id }) => answer(async () => full
		? context.schemaDoc()
		: tablesOf(context, analysis_id).map(t => `${t.name} (${t.rows} rows): ${t.columns.map(c => c.name).join(', ')}`).join('\n')));
};

async function waitForAnalysis({ jobs, owner }: McpContext, id: string): Promise<string> {
	const timeout = new Promise<null>(resolve => setTimeout(resolve, WAIT_FOR_ANALYSIS_MS, null).unref());
	await Promise.race([jobs.whenDone(owner, id), timeout]);
	const job = jobs.get(owner, id);
	if (!job) throw new SqlError('There is no analysis with this id. It may have expired.');
	const result = jobs.report(owner, id);
	if (result) return report(id, result);
	if (job.state === 'failed') throw new SqlError(`The analysis failed: ${job.error}`);
	if (job.state === 'cancelled') return 'The analysis was cancelled.';
	return `Still running (${job.step ?? 'waiting for its turn'}${job.total ? `, ${job.done} of ${job.total}` : ''}). Call nifi_analysis_result with analysis_id ${id} to keep waiting.`;
}

function latest({ jobs, owner }: McpContext): AnalysisInfo {
	const job = jobs.list(owner).find(info => info.state === 'completed') ?? jobs.list(owner)[0];
	if (!job) throw new SqlError('There is no analysis yet. Call nifi_analyze first.');
	return job;
}

const databaseOf = (context: McpContext, id: string | undefined): string =>
	available(context.jobs.filePath(context.owner, id ?? latest(context).id));

const tablesOf = (context: McpContext, id: string | undefined): readonly TableInfo[] =>
	available(context.jobs.tables(context.owner, id ?? latest(context).id));

function available<T>(found: T | null): T {
	if (found === null) throw new SqlError('This analysis is not available. Call nifi_analyze first.');
	return found;
}
