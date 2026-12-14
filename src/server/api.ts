import { Router } from 'express';
import { z } from 'zod';
import { EXAMPLE_QUERIES } from '../analysis/examples.js';
import type { JobManager } from '../analysis/jobs.js';
import { readHistory, readReport, readTables } from '../analysis/report.js';
import { runQuery } from '../analysis/sql.js';
import type { ApprovalStore } from '../changes/approvals.js';
import { APP_VERSION, DEFAULT_PROVENANCE_EVENTS, MAX_PROVENANCE_EVENTS, type AppConfig } from '../config.js';
import type { McpEndpoint } from '../mcp/http.js';
import { getCluster, getFlowStatus, getGroupFlow, getStatusHistory, searchFlow } from '../nifi/reads.js';
import type {
	AnalysisDetails, AnalysisInfo, AnalysisReport, AppInfo, ChangeRequest, GroupFlow, LiveStatus, McpTokenInfo,
	NewMcpToken, QueryHelp, SearchHit, SessionInfo, SqlResult, StatusPoint,
} from '../shared/api.js';
import type { ConnectionRegistry, SignedIn } from './connections.js';
import { abortWithClient, clearSessionCookie, createSessionLookup, HttpError, isForSession, param, parse, requireOwnHeader, sessionCookie, setSessionCookie } from './http.js';
import { rateLimit } from './rate-limit.js';

export interface ApiServices {
	readonly config: AppConfig;
	readonly connections: ConnectionRegistry;
	readonly jobs: JobManager;
	readonly approvals: ApprovalStore;
	readonly mcp: McpEndpoint;
}

const SIGN_INS_PER_MINUTE = 10;
const ONE_MINUTE_MS = 60_000;
/** The page asks again every few seconds, so it is better to say soon that NiFi hangs than to wait for it. */
const LIVE = { timeoutMs: 10_000, retry: false };

const signIn = z.object({
	url: z.string().trim().min(1, 'Enter the address of your NiFi.').max(2000),
	username: z.string().max(500).default(''),
	password: z.string().max(5000).default(''),
	verifyTls: z.boolean().default(false),
});
const analysisRequest = z.object({
	groupId: z.string().trim().min(1).max(100).default('root'),
	provenanceEvents: z.number().int().min(0).max(MAX_PROVENANCE_EVENTS).default(DEFAULT_PROVENANCE_EVENTS),
	provenanceHours: z.number().positive().max(24 * 365).optional(),
});
const sqlRequest = z.object({ sql: z.string().max(50_000).trim().min(1, 'Enter a query.') });
const decision = z.object({ decision: z.enum(['approve', 'reject']) });
const searchQuery = z.object({ q: z.string().trim().min(1).max(200) });
const logQuery = z.object({ after: z.coerce.number().int().min(0).default(0) });

export function createApi({ config, connections, jobs, approvals, mcp }: ApiServices): Router {
	const api = Router();
	const signed = createSessionLookup(connections);
	api.use(requireOwnHeader);
	api.use((_req, res, next) => {
		res.setHeader('Cache-Control', 'no-store');
		next();
	});

	api.get('/app', (_req, res) => {
		res.json({
			version: APP_VERSION,
			defaultUrl: config.nifi.url ?? null,
			verifyTlsByDefault: config.nifi.verifyTls,
			defaultProvenanceEvents: DEFAULT_PROVENANCE_EVENTS,
			maxProvenanceEvents: MAX_PROVENANCE_EVENTS,
			analysisTtlHours: config.analysisTtlMs / 3_600_000,
			approval: config.mcp.approval,
		} satisfies AppInfo);
	});

	// --- Session ---------------------------------------------------------------
	const toSession = ({ key, client, nifi }: SignedIn): SessionInfo => ({ key, url: client.url, username: client.username, nifi });
	api.post('/session', rateLimit(SIGN_INS_PER_MINUTE, ONE_MINUTE_MS), async (req, res) => {
		const { sessionId, connection } = await connections.signIn(parse(signIn, req.body));
		connections.signOut(sessionCookie(req));
		setSessionCookie(req, res, sessionId);
		res.status(201).json(toSession(connection));
	});
	api.get('/session', (req, res) => void res.json(toSession(signed(req))));
	api.delete('/session', (req, res) => {
		const session = connections.session(sessionCookie(req));
		// An older tab signs itself out, not the newer sign-in of another tab.
		if (!session || isForSession(req, session.key)) {
			connections.signOut(sessionCookie(req));
			clearSessionCookie(res);
		}
		res.status(204).end();
	});

	// --- Live flow ---------------------------------------------------------------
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

	// --- Analyses ------------------------------------------------------------------
	const databaseOf = (owner: string, id: string): string => {
		const filePath = jobs.filePath(owner, id);
		if (!filePath) throw new HttpError(404, 'This analysis is not available any more. Run it again.');
		return filePath;
	};
	api.get('/analyses', (req, res) => void res.json(jobs.list(signed(req).owner) satisfies AnalysisInfo[]));
	api.post('/analyses', (req, res) => {
		const { owner, client } = signed(req);
		res.status(202).json(jobs.start(owner, client, parse(analysisRequest, req.body)) satisfies AnalysisInfo);
	});
	api.get('/analyses/:id', (req, res) => {
		const details: AnalysisDetails | null = jobs.get(signed(req).owner, param(req, 'id'), parse(logQuery, req.query).after);
		if (!details) throw new HttpError(404, 'This analysis is not available any more. Run it again.');
		res.json(details);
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
		res.json(readReport(databaseOf(signed(req).owner, param(req, 'id'))) satisfies AnalysisReport);
	});
	api.get('/analyses/:id/processors/:processorId/history', (req, res) => {
		res.json(readHistory(databaseOf(signed(req).owner, param(req, 'id')), param(req, 'processorId')) satisfies StatusPoint[]);
	});
	api.get('/analyses/:id/query-help', (req, res) => {
		res.json({ tables: readTables(databaseOf(signed(req).owner, param(req, 'id'))), examples: EXAMPLE_QUERIES } satisfies QueryHelp);
	});
	api.post('/analyses/:id/query', async (req, res) => {
		const filePath = databaseOf(signed(req).owner, param(req, 'id'));
		res.json(await runQuery(filePath, parse(sqlRequest, req.body).sql) satisfies SqlResult);
	});
	api.get('/analyses/:id/download', (req, res) => {
		const { owner } = signed(req);
		const id = param(req, 'id');
		const filePath = databaseOf(owner, id);
		const details = jobs.get(owner, id);
		res.download(filePath, downloadName(details?.summary?.groupName ?? 'flow', details?.createdAt ?? Date.now()), { dotfiles: 'allow' });
	});

	// --- Changes and AI access --------------------------------------------------------
	// The page asks for this even in a hidden tab, so it must not keep a forgotten session open.
	api.get('/changes', (req, res) => void res.json(approvals.list(signed(req, { isUse: false }).owner) satisfies ChangeRequest[]));
	api.post('/changes/:id', (req, res) => {
		const { owner } = signed(req);
		const id = param(req, 'id');
		if (!approvals.decide(owner, id, parse(decision, req.body).decision, 'web')) {
			throw new HttpError(409, 'This change was already decided or has expired.');
		}
		res.json(approvals.get(owner, id));
	});
	api.get('/mcp-token', (req, res) => void res.json(connections.mcpTokenInfo(signed(req).owner) satisfies McpTokenInfo));
	api.post('/mcp-token', (req, res) => {
		const connection = signed(req);
		mcp.disconnect(connection.owner);
		res.status(201).json({ token: connections.createMcpToken(connection) } satisfies NewMcpToken);
	});
	api.delete('/mcp-token', (req, res) => {
		const { owner } = signed(req);
		connections.revokeMcpToken(owner);
		mcp.disconnect(owner);
		res.status(204).end();
	});

	api.use((_req, _res) => {
		throw new HttpError(404, 'There is nothing at this address.');
	});
	return api;
}

/** `nifi-deliver-2026-12-14-1905.db` */
function downloadName(groupName: string, createdAt: number): string {
	const slug = groupName.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '') || 'flow';
	const time = new Date(createdAt).toISOString().slice(0, 16).replace('T', '-').replace(':', '');
	return `nifi-${slug}-${time}.db`;
}
