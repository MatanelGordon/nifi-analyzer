import type { Router } from 'express';
import { z } from 'zod';
import { EXAMPLE_QUERIES } from '../analysis/examples.js';
import type { JobManager } from '../analysis/jobs.js';
import { readHistory } from '../analysis/report.js';
import { runQuery } from '../analysis/sql.js';
import { APP_VERSION, DEFAULT_PROVENANCE_EVENTS, MAX_PROVENANCE_EVENTS, type AppConfig } from '../config.js';
import { getCluster, getFlowStatus, getGroupFlow, getStatusHistory, searchFlow } from '../nifi/reads.js';
import type {
	AnalysisDetails, AnalysisInfo, AnalysisReport, AppInfo, GroupFlow, LiveStatus, QueryHelp, SearchHit, SqlResult, StatusPoint,
} from '../shared/api.js';
import type { ConnectionRegistry } from './connections.js';
import { abortWithClient, HttpError, param, parse, type Signed } from './http.js';
import { createSignedApi } from './signed-api.js';

export interface ApiServices {
	readonly config: AppConfig;
	readonly connections: ConnectionRegistry;
	readonly jobs: JobManager;
}

const SESSION_COOKIE = 'nifi_analyzer_session';
/** The page asks again every few seconds, so it is better to say soon that NiFi hangs than to wait for it. */
const LIVE = { timeoutMs: 10_000, retry: false };

const analysisRequest = z.object({
	groupId: z.string().trim().min(1).max(100).default('root'),
	provenanceEvents: z.number().int().min(0).max(MAX_PROVENANCE_EVENTS).default(DEFAULT_PROVENANCE_EVENTS),
	provenanceHours: z.number().positive().max(24 * 365).optional(),
});
const sqlRequest = z.object({ sql: z.string().max(50_000).trim().min(1, 'Enter a query.') });
const searchQuery = z.object({ q: z.string().trim().min(1).max(200) });
const logQuery = z.object({ after: z.coerce.number().int().min(0).default(0) });

export function createApi(services: ApiServices): Router {
	return createSignedApi({
		connections: services.connections,
		cookieName: SESSION_COOKIE,
		addRoutes(api, signed) {
			addInfo(api, services.config);
			addLiveFlow(api, signed);
			addAnalyses(api, signed, services.jobs);
		},
	});
}

function addInfo(api: Router, config: AppConfig): void {
	api.get('/app', (_req, res) => {
		res.json({
			version: APP_VERSION,
			defaultUrl: config.nifi.url ?? null,
			verifyTlsByDefault: config.nifi.verifyTls,
			defaultProvenanceEvents: DEFAULT_PROVENANCE_EVENTS,
			maxProvenanceEvents: MAX_PROVENANCE_EVENTS,
			analysisTtlHours: config.analysisTtlMs / 3_600_000,
		} satisfies AppInfo);
	});
}

function addLiveFlow(api: Router, signed: Signed): void {
	api.get('/status', async (req, res) => {
		const { client } = signed(req);
		const options = { ...LIVE, signal: abortWithClient(res) };
		const [flow, cluster] = await Promise.all([getFlowStatus(client, options), getCluster(client, options)]);
		res.json({ flow, cluster, at: Date.now() } satisfies LiveStatus);
	});
	api.get('/groups/:id', async (req, res) => {
		const flow: GroupFlow = await getGroupFlow(signed(req).client, param(req, 'id'), { ...LIVE, signal: abortWithClient(res) });
		res.json(flow);
	});
	api.get('/processors/:id/history', async (req, res) => {
		const { total } = await getStatusHistory(signed(req).client, param(req, 'id'), { signal: abortWithClient(res) });
		res.json(total satisfies readonly StatusPoint[]);
	});
	api.get('/search', async (req, res) => {
		const { q } = parse(searchQuery, req.query);
		const hits: SearchHit[] = await searchFlow(signed(req).client, q, { signal: abortWithClient(res) });
		res.json(hits);
	});
}

function addAnalyses(api: Router, signed: Signed, jobs: JobManager): void {
	const available = <T>(found: T | null): T => {
		if (found === null) throw new HttpError(404, 'This analysis is not available any more. Run it again.');
		return found;
	};
	const databaseOf = (owner: string, id: string): string => available(jobs.filePath(owner, id));
	api.get('/analyses', (req, res) => void res.json(jobs.list(signed(req).owner) satisfies AnalysisInfo[]));
	api.post('/analyses', (req, res) => {
		const { owner, client } = signed(req);
		res.status(202).json(jobs.start(owner, client, parse(analysisRequest, req.body)) satisfies AnalysisInfo);
	});
	api.get('/analyses/:id', (req, res) => {
		res.json(available(jobs.get(signed(req).owner, param(req, 'id'), parse(logQuery, req.query).after)) satisfies AnalysisDetails);
	});
	api.post('/analyses/:id/cancel', (req, res) => {
		if (!jobs.cancel(signed(req).owner, param(req, 'id'))) throw new HttpError(409, 'This analysis is not running.');
		res.status(202).end();
	});
	api.delete('/analyses/:id', (req, res) => {
		if (!jobs.remove(signed(req).owner, param(req, 'id'))) throw new HttpError(404, 'This analysis is already gone.');
		res.status(204).end();
	});
	api.get('/analyses/:id/report', (req, res) => {
		res.json(available(jobs.report(signed(req).owner, param(req, 'id'))) satisfies AnalysisReport);
	});
	api.get('/analyses/:id/processors/:processorId/history', (req, res) => {
		res.json(readHistory(databaseOf(signed(req).owner, param(req, 'id')), param(req, 'processorId')) satisfies StatusPoint[]);
	});
	api.get('/analyses/:id/query-help', (req, res) => {
		res.json({ tables: available(jobs.tables(signed(req).owner, param(req, 'id'))), examples: EXAMPLE_QUERIES } satisfies QueryHelp);
	});
	api.post('/analyses/:id/query', async (req, res) => {
		const filePath = databaseOf(signed(req).owner, param(req, 'id'));
		res.json(await runQuery(filePath, parse(sqlRequest, req.body).sql, { signal: abortWithClient(res) }) satisfies SqlResult);
	});
	api.get('/analyses/:id/download', (req, res) => {
		const { owner } = signed(req);
		const id = param(req, 'id');
		const filePath = databaseOf(owner, id);
		const details = jobs.get(owner, id);
		res.download(filePath, downloadName(details?.summary?.groupName ?? 'flow', details?.createdAt ?? Date.now()), { dotfiles: 'allow' });
	});
}

/** `nifi-deliver-2026-12-14-1905.db` */
function downloadName(groupName: string, createdAt: number): string {
	const slug = groupName.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '') || 'flow';
	const time = new Date(createdAt).toISOString().slice(0, 16).replace('T', '-').replace(':', '');
	return `nifi-${slug}-${time}.db`;
}
